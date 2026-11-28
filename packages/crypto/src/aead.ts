// SPDX-License-Identifier: Apache-2.0
// AES-256-GCM framing shared by items and wraps: 0x01 || nonce(12) || ciphertext+tag(16) (doc/06-crypto.md).
import { concat, own } from './encoding.js';
import { CryptoError } from './errors.js';

export const FORMAT_VERSION = 0x01;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const KEY_BYTES = 32;

export async function importAesKey(raw: Uint8Array, extractable = false): Promise<CryptoKey> {
  if (raw.length !== KEY_BYTES) throw new CryptoError('bad_format', 'AES key must be 32 bytes');
  return crypto.subtle.importKey('raw', own(raw), { name: 'AES-GCM' }, extractable, ['encrypt', 'decrypt']);
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

/** Encrypt with an explicit nonce. Production callers use `sealRandom`; fixed nonces are for vectors only. */
export async function seal(
  key: CryptoKey,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  if (nonce.length !== NONCE_BYTES) throw new CryptoError('bad_format', 'nonce must be 12 bytes');
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: own(nonce), additionalData: own(aad), tagLength: TAG_BYTES * 8 },
    key,
    own(plaintext),
  );
  return concat(Uint8Array.of(FORMAT_VERSION), nonce, new Uint8Array(ct));
}

/** Encrypt with a fresh random nonce (required for every write). */
export function sealRandom(key: CryptoKey, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  return seal(key, randomBytes(NONCE_BYTES), plaintext, aad);
}

export async function open(key: CryptoKey, sealed: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  if (sealed.length < 1 + NONCE_BYTES + TAG_BYTES || sealed[0] !== FORMAT_VERSION) {
    throw new CryptoError('bad_format', 'unknown ciphertext format');
  }
  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: own(sealed.subarray(1, 1 + NONCE_BYTES)),
        additionalData: own(aad),
        tagLength: TAG_BYTES * 8,
      },
      key,
      own(sealed.subarray(1 + NONCE_BYTES)),
    );
    return new Uint8Array(pt);
  } catch {
    throw new CryptoError('wrong_secret', 'decryption failed');
  }
}
