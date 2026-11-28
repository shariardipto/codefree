// SPDX-License-Identifier: Apache-2.0
// Argon2id passphrase key derivation (doc/06-crypto.md, formats). Runs on clients only, never on the server.
import { argon2id } from 'hash-wasm';
import { fromBase64Url } from './encoding.js';
import { assertKdfParams, type KdfParams } from './kdf-params.js';

export { assertKdfParams, DEFAULT_KDF, type KdfParams, SALT_BYTES } from './kdf-params.js';

/** Derive the 32-byte passphrase key. The passphrase is NFKC-normalised so every device derives the same key. */
export async function deriveKey(passphrase: string, params: KdfParams): Promise<Uint8Array> {
  assertKdfParams(params);
  return argon2id({
    password: passphrase.normalize('NFKC'),
    salt: fromBase64Url(params.salt),
    parallelism: params.p,
    iterations: params.t,
    memorySize: params.m,
    hashLength: 32,
    outputType: 'binary',
  });
}
