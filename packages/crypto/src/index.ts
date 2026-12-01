// SPDX-License-Identifier: Apache-2.0
// @codefree/crypto: vault key, Argon2id, item encryption, wraps (doc/06-crypto.md). REVIEW REQUIRED.
export { FORMAT_VERSION, KEY_BYTES, NONCE_BYTES, TAG_BYTES } from './aead.js';
export { fromBase64Url, toBase64Url } from './encoding.js';
export { CryptoError, type CryptoErrorCode } from './errors.js';
export { assertKdfParams, DEFAULT_KDF, deriveKey, type KdfParams } from './kdf.js';
export {
  type KeyContext,
  type Keyring,
  MAX_SECRET_LENGTH,
  newKeyEntry,
  openSecret,
  parseKeyring,
  sealSecret,
  secretHint,
} from './keyring.js';
export {
  assertPassphrase,
  changePassphrase,
  createVault,
  decodeRecoveryKey,
  decryptItem,
  encodeRecoveryKey,
  encryptItem,
  type ItemContext,
  type ItemPlaintext,
  importVaultKey,
  MAX_ITEM_CIPHERTEXT_BYTES,
  MIN_PASSPHRASE_LENGTH,
  type NewVault,
  newRecoveryKey,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type VaultRecord,
} from './vault.js';
