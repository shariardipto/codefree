// SPDX-License-Identifier: Apache-2.0
// @codefree/crypto: values sealed at rest on a device, and the server's keyring for provider keys (doc/06-crypto.md).
// REVIEW REQUIRED.
export { FORMAT_VERSION, KEY_BYTES, NONCE_BYTES, TAG_BYTES } from './aead.js';
export { fromBase64Url, toBase64Url } from './encoding.js';
export { CryptoError, type CryptoErrorCode } from './errors.js';
export {
  decryptItem,
  encryptItem,
  type ItemContext,
  type ItemPlaintext,
  importItemKey,
  MAX_ITEM_CIPHERTEXT_BYTES,
} from './item.js';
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
