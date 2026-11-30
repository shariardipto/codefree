// SPDX-License-Identifier: Apache-2.0
// Local tool tokens (doc/04-gateway.md, local tool tokens). REVIEW REQUIRED.
// `cfk_` + 32 random bytes (base64url). Only the SHA-256 hash is stored; a lookup by hash never compares secrets.

export const TOKEN_PREFIX = 'cfk_';

export interface ToolToken {
  /** The tool it was minted for, e.g. "claude-code". */
  tool: string;
  /** The profile its requests use by default; null means the client picks a model. */
  profile: string | null;
  scopes: readonly string[];
  expiresAt?: number | null;
  revokedAt?: number | null;
  /** A paired web page's token: it works only from this origin, and only from a browser there. */
  origin?: string | null;
}

export interface TokenStore {
  lookup(hash: string): Promise<ToolToken | undefined>;
  /** Records use, at most once a minute is plenty; optional. */
  touch?(hash: string, now: number): Promise<void>;
}

/** The scope every model request needs. */
export const GATEWAY_SCOPE = 'gateway';
/** The scope /mcp needs (ADR-027). A token may hold either or both. */
export const MCP_SCOPE = 'mcp';

const SCOPE_REFUSAL: Readonly<Record<string, string>> = {
  [GATEWAY_SCOPE]: 'This Codefree token may not call models.',
  [MCP_SCOPE]: 'This Codefree token may not use MCP. Make one with `codefree mcp token`.',
};

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateToolToken(): string {
  return `${TOKEN_PREFIX}${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

export async function hashToken(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The token a client sent: `Authorization: Bearer …` (OpenAI style) or `x-api-key` (Anthropic style). */
export function tokenFromHeaders(headers: Headers): string | undefined {
  const bearer = /^Bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '')?.[1];
  const token = bearer ?? headers.get('x-api-key') ?? undefined;
  return token?.startsWith(TOKEN_PREFIX) ? token : undefined;
}

/** Constant-time string comparison (for the local admin token, which is compared, not looked up). */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export type TokenCheck =
  | { ok: true; token: ToolToken; hash: string }
  | { ok: false; status: 401 | 403; message: string };

export async function checkToolToken(
  headers: Headers,
  store: TokenStore,
  now: number,
  scope: string = GATEWAY_SCOPE,
): Promise<TokenCheck> {
  const raw = tokenFromHeaders(headers);
  if (!raw)
    return {
      ok: false,
      status: 401,
      message: 'Send a Codefree tool token (cfk_…). Create one with `codefree setup`.',
    };
  const hash = await hashToken(raw);
  const token = await store.lookup(hash);
  if (!token || token.revokedAt || (token.expiresAt != null && token.expiresAt <= now)) {
    return { ok: false, status: 401, message: 'This Codefree token is unknown, revoked or expired.' };
  }
  if (!token.scopes.includes(scope)) {
    return {
      ok: false,
      status: 403,
      message: SCOPE_REFUSAL[scope] ?? `This Codefree token lacks the ${scope} scope.`,
    };
  }
  return { ok: true, token, hash };
}
