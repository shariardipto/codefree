// SPDX-License-Identifier: Apache-2.0
// Provider keys at rest on the server (ADR-041; doc/06-crypto.md, server keys). REVIEW REQUIRED.
//   - The master keys come from one secret, `KEY_ENCRYPTION_KEY`: `<id>:<32 bytes, base64url>`, comma-separated, the
//     first one current. Older ones only open what they sealed, so a new key can take over without a re-encryption.
//   - Each secret is sealed with AES-256-GCM and a fresh nonce, with the user id and the key's reference (a
//     connection id, or `mcp:<server>`) as associated data: a sealed value copied to another user or reference fails.
//   - Stored as `<key id>.<base64url of the AEAD frame>` (aead.ts). Nothing here logs, and errors never carry a key.
import { importAesKey, KEY_BYTES, open, sealRandom } from './aead.js';
import { fromBase64Url, toBase64Url } from './encoding.js';
import { CryptoError } from './errors.js';

const KEY_ID = /^[a-z0-9]{1,16}$/;
/** A secret this long is a mistake, not a key (and stays well inside the 10 ms CPU budget). */
export const MAX_SECRET_LENGTH = 4096;

export interface Keyring {
  /** The key id new values are sealed with. */
  readonly current: string;
  readonly keys: ReadonlyMap<string, CryptoKey>;
}

/** Where a sealed value belongs: it opens only for the same user and reference. */
export interface KeyContext {
  userId: string;
  /** A connection id, or `mcp:<server name>`. */
  ref: string;
}

/** The keyring from `KEY_ENCRYPTION_KEY`. A missing or malformed secret is an error that names the problem only. */
export async function parseKeyring(secret: string | undefined): Promise<Keyring> {
  if (!secret?.trim()) throw new CryptoError('bad_format', 'KEY_ENCRYPTION_KEY is not set');
  const keys = new Map<string, CryptoKey>();
  let current: string | undefined;
  for (const part of secret.split(',')) {
    const [id, encoded, extra] = part.trim().split(':');
    if (!id || !KEY_ID.test(id) || !encoded || extra !== undefined)
      throw new CryptoError('bad_format', 'KEY_ENCRYPTION_KEY must be <id>:<base64url key>, comma-separated');
    if (keys.has(id)) throw new CryptoError('bad_format', `KEY_ENCRYPTION_KEY repeats the key id ${id}`);
    let raw: Uint8Array;
    try {
      raw = fromBase64Url(encoded);
    } catch {
      throw new CryptoError('bad_format', `KEY_ENCRYPTION_KEY key ${id} isn't base64url`);
    }
    if (raw.length !== KEY_BYTES)
      throw new CryptoError('bad_format', `KEY_ENCRYPTION_KEY key ${id} must be ${KEY_BYTES} bytes`);
    keys.set(id, await importAesKey(raw));
    current ??= id;
  }
  return { current: current as string, keys };
}

const aadFor = (context: KeyContext) =>
  new TextEncoder().encode(`codefree-key:v1:${context.userId}:${context.ref}`);

/** A secret sealed with the current master key, for this user and reference. */
export async function sealSecret(keyring: Keyring, secret: string, context: KeyContext): Promise<string> {
  if (!secret) throw new CryptoError('bad_format', 'nothing to seal');
  if (secret.length > MAX_SECRET_LENGTH) throw new CryptoError('too_large', 'the key is too long');
  const key = keyring.keys.get(keyring.current) as CryptoKey;
  const sealed = await sealRandom(key, new TextEncoder().encode(secret), aadFor(context));
  return `${keyring.current}.${toBase64Url(sealed)}`;
}

/** The secret, if it was sealed for this user and reference with a key the keyring still has. */
export async function openSecret(keyring: Keyring, stored: string, context: KeyContext): Promise<string> {
  const dot = stored.indexOf('.');
  const id = stored.slice(0, dot);
  const key = dot > 0 ? keyring.keys.get(id) : undefined;
  if (!key) throw new CryptoError('wrong_secret', 'sealed with a key this server no longer has');
  let frame: Uint8Array;
  try {
    frame = fromBase64Url(stored.slice(dot + 1));
  } catch {
    throw new CryptoError('bad_format', 'unknown ciphertext format');
  }
  return new TextDecoder().decode(await open(key, frame, aadFor(context)));
}

/** What the website shows of a key: its last four characters. */
export const secretHint = (secret: string): string => secret.slice(-4);

/** A new `KEY_ENCRYPTION_KEY` entry (16-operations.md): `<id>:<32 random bytes, base64url>`. */
export function newKeyEntry(id: string): string {
  if (!KEY_ID.test(id))
    throw new CryptoError('bad_format', 'a key id is 1 to 16 lowercase letters or digits');
  const raw = new Uint8Array(KEY_BYTES);
  crypto.getRandomValues(raw);
  return `${id}:${toBase64Url(raw)}`;
}
