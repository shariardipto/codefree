// SPDX-License-Identifier: Apache-2.0
// IDE connect (doc/05-accounts-sync.md, device sessions; doc/08-data-api.md, connect). REVIEW REQUIRED.
//   1. The editor makes a `state` and a PKCE verifier, and opens the web app with `state` and the S256 challenge.
//   2. The signed-in web app calls startConnect(): an 8-character code, stored only as a hash, valid 10 minutes.
//   3. The web app hands the code to the editor through its URI handler.
//   4. The editor calls exchangeConnect() with the code, its state and the verifier, and gets its own session.
// A code works once. It is claimed before the PKCE check, so a wrong verifier burns it.
import { type ServerDb, serverSchema as s } from '@codefree/db';
import { CodefreeError, DEFAULT_QUOTAS } from '@codefree/shared';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { type Auth, tooManyDevices } from './config.js';
import { activeDeviceCount, createDeviceRow, describeDevice } from './devices.js';

export const CONNECT_CODE_TTL_MS = 10 * 60 * 1000;
/** Crockford base32: no I, L, O or U, so codes survive being read aloud or retyped. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 8;

const STATE = /^[A-Za-z0-9_-]{16,128}$/;
/** base64url(SHA-256(verifier)), unpadded: always 43 characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** RFC 7636, section 4.1. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

/** The S256 PKCE challenge for a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(await sha256(verifier));
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Constant-time comparison of two strings of public length. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Uppercases and maps the look-alikes people type (O→0, I/L→1); drops spaces and dashes. */
export function normaliseConnectCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  // 256 is a multiple of 32, so masking keeps the distribution uniform.
  return Array.from(bytes, (b) => CODE_ALPHABET[b & 31]).join('');
}

const invalid = (field: string) => new CodefreeError('invalid_request', `${field} is missing or malformed.`);
const refused = () => new CodefreeError('unauthorized', 'This code is invalid, expired or already used.');

export async function startConnect(
  db: ServerDb,
  input: { userId: string; state: string; challenge: string; now: number },
): Promise<{ code: string; expiresAt: number }> {
  if (!STATE.test(input.state)) throw invalid('state');
  if (!CHALLENGE.test(input.challenge)) throw invalid('challenge');
  const code = newCode();
  const expiresAt = input.now + CONNECT_CODE_TTL_MS;
  await db.insert(s.connectCode).values({
    codeHash: hex(await sha256(code)),
    userId: input.userId,
    challenge: input.challenge,
    state: input.state,
    expiresAt,
  });
  return { code, expiresAt };
}

export interface ConnectSession {
  userId: string;
  deviceId: string;
  /** The editor's bearer token. */
  token: string;
  expiresAt: number;
}

export async function exchangeConnect(
  db: ServerDb,
  auth: Auth,
  input: {
    code: string;
    state: string;
    verifier: string;
    now: number;
    userAgent?: string | null;
    name?: string | null;
    maxDevices?: number;
  },
): Promise<ConnectSession> {
  const code = normaliseConnectCode(input.code ?? '');
  if (code.length !== CODE_LENGTH || [...code].some((c) => !CODE_ALPHABET.includes(c))) throw invalid('code');
  if (!STATE.test(input.state ?? '')) throw invalid('state');
  if (!VERIFIER.test(input.verifier ?? '')) throw invalid('verifier');

  // Claim the code atomically: only one exchange can ever see it.
  const [claimed] = await db
    .update(s.connectCode)
    .set({ usedAt: input.now })
    .where(
      and(
        eq(s.connectCode.codeHash, hex(await sha256(code))),
        isNull(s.connectCode.usedAt),
        gt(s.connectCode.expiresAt, input.now),
      ),
    )
    .returning();
  if (!claimed) throw refused();
  if (!sameText(claimed.state, input.state)) throw refused();
  if (!sameText(claimed.challenge, await pkceChallenge(input.verifier))) throw refused();

  const maxDevices = input.maxDevices ?? DEFAULT_QUOTAS.devicesPerUser;
  if ((await activeDeviceCount(db, claimed.userId)) >= maxDevices) {
    throw new CodefreeError('quota_exceeded', tooManyDevices(maxDevices));
  }
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(claimed.userId, false, {
    userAgent: input.userAgent ?? '',
  });
  if (!session) throw new CodefreeError('internal', 'Could not create a session.');
  const { name, platform } = describeDevice({ kind: 'vscode', userAgent: input.userAgent, name: input.name });
  const deviceId = await createDeviceRow(db, {
    userId: claimed.userId,
    sessionId: session.id,
    kind: 'vscode',
    name,
    platform,
    now: input.now,
  });
  return { userId: claimed.userId, deviceId, token: session.token, expiresAt: session.expiresAt.getTime() };
}
