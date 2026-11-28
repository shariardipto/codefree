// SPDX-License-Identifier: Apache-2.0

export type CryptoErrorCode =
  /** Wrong passphrase or recovery key, or ciphertext that fails authentication. */
  'wrong_secret' | 'bad_format' | 'too_large' | 'weak_passphrase' | 'bad_kdf';

/** Never carries key material or plaintext in its message. */
export class CryptoError extends Error {
  readonly code: CryptoErrorCode;
  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}
