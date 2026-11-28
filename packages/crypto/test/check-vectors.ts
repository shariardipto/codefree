// SPDX-License-Identifier: Apache-2.0
// Runtime-neutral vector check shared by Vitest (Node, workerd, Chromium) and the Bun script.
import { importAesKey, open, seal } from '../src/aead.js';
import { fromBase64Url, fromUtf8, toBase32, toBase64Url, utf8 } from '../src/encoding.js';
import { deriveKey, type KdfParams } from '../src/kdf.js';
import { decodeRecoveryKey, encodeRecoveryKey } from '../src/vault.js';
import vectors from './vectors.json' with { type: 'json' };

export interface VectorOptions {
  /** Argon2 needs runtime WebAssembly compilation, which workerd forbids; the server never derives keys. */
  skipArgon2?: boolean;
}

export async function checkVectors(options: VectorOptions = {}): Promise<string[]> {
  const failures: string[] = [];
  const expectEq = (name: string, actual: string, expected: string) => {
    if (actual !== expected) failures.push(`${name}: expected ${expected}, got ${actual}`);
  };

  if (!options.skipArgon2) {
    for (const v of vectors.argon2id) {
      const key = await deriveKey(v.passphrase, v.kdf as KdfParams);
      expectEq(`argon2id(${v.passphrase})`, toBase64Url(key), v.key);
    }
  }

  for (const v of vectors.aead) {
    const key = await importAesKey(fromBase64Url(v.key));
    const plaintext =
      'plaintext' in v && v.plaintext ? utf8(v.plaintext) : fromBase64Url(v.plaintextBytes ?? '');
    const sealed = await seal(key, fromBase64Url(v.nonce), plaintext, utf8(v.aad));
    expectEq(`seal(${v.name})`, toBase64Url(sealed), v.sealed);
    const opened = await open(key, fromBase64Url(v.sealed), utf8(v.aad));
    expectEq(`open(${v.name})`, toBase64Url(opened), toBase64Url(plaintext));
    if ('plaintext' in v && v.plaintext) expectEq(`utf8(${v.name})`, fromUtf8(opened), v.plaintext);
  }

  for (const v of vectors.base32) expectEq(`base32(${v.input})`, toBase32(utf8(v.input)), v.output);

  expectEq(
    'recovery encode',
    encodeRecoveryKey(fromBase64Url(vectors.recovery.raw)),
    vectors.recovery.encoded,
  );
  expectEq(
    'recovery decode',
    toBase64Url(decodeRecoveryKey(vectors.recovery.encoded.toLowerCase().replace(/-/g, ' '))),
    vectors.recovery.raw,
  );

  return failures;
}
