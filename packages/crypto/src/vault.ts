// SPDX-License-Identifier: Apache-2.0
// Vault key lifecycle and item encryption (doc/06-crypto.md). MAINTAINER REVIEW REQUIRED for every change.
import { importAesKey, KEY_BYTES, open, randomBytes, sealRandom } from './aead.js';
import { fromBase32, fromBase64Url, fromUtf8, toBase32, toBase64Url, utf8 } from './encoding.js';
import { CryptoError } from './errors.js';
import { DEFAULT_KDF, deriveKey, type KdfParams, SALT_BYTES } from './kdf.js';

export const MIN_PASSPHRASE_LENGTH = 12;
export const MAX_ITEM_CIPHERTEXT_BYTES = 16 * 1024;

/** What the server stores in `vault_key` (doc/08-data-api.md). Contains no usable key material. */
export interface VaultRecord {
  key_version: number;
  kdf: KdfParams;
  wrap_passphrase: string;
  wrap_recovery: string;
}

export interface ItemContext {
  userId: string;
  itemId: string;
  keyVersion: number;
}

export interface ItemPlaintext {
  kind: string;
  schema_version: number;
  data: unknown;
}

type WrapPurpose = 'passphrase' | 'recovery';

export const itemAad = (ctx: ItemContext) =>
  utf8(`codefree:item:v1:${ctx.userId}:${ctx.itemId}:${ctx.keyVersion}`);
export const wrapAad = (userId: string, purpose: WrapPurpose, keyVersion: number) =>
  utf8(`codefree:vault-key:v1:${userId}:${purpose}:${keyVersion}`);

/** 52 base32 characters in groups of 4, e.g. ABCD-EFGH-... */
export function encodeRecoveryKey(raw: Uint8Array): string {
  if (raw.length !== KEY_BYTES) throw new CryptoError('bad_format', 'recovery key must be 32 bytes');
  return (
    toBase32(raw)
      .match(/.{1,4}/g)
      ?.join('-') ?? ''
  );
}

/** Accepts any case, with or without dashes and spaces. */
export function decodeRecoveryKey(text: string): Uint8Array {
  return fromBase32(text.replace(/[\s-]/g, ''), KEY_BYTES);
}

export function assertPassphrase(passphrase: string): void {
  if ([...passphrase.normalize('NFKC')].length < MIN_PASSPHRASE_LENGTH) {
    throw new CryptoError(
      'weak_passphrase',
      `passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`,
    );
  }
}

async function wrap(wrappingKeyRaw: Uint8Array, vaultKey: Uint8Array, aad: Uint8Array): Promise<string> {
  const key = await importAesKey(wrappingKeyRaw);
  return toBase64Url(await sealRandom(key, vaultKey, aad));
}

async function unwrap(wrappingKeyRaw: Uint8Array, wrapped: string, aad: Uint8Array): Promise<Uint8Array> {
  const key = await importAesKey(wrappingKeyRaw);
  const vaultKey = await open(key, fromBase64Url(wrapped), aad);
  if (vaultKey.length !== KEY_BYTES) throw new CryptoError('bad_format', 'vault key has the wrong length');
  return vaultKey;
}

async function passphraseWrap(
  userId: string,
  vaultKey: Uint8Array,
  passphrase: string,
  keyVersion: number,
): Promise<{ kdf: KdfParams; wrap: string }> {
  assertPassphrase(passphrase);
  const kdf: KdfParams = { ...DEFAULT_KDF, salt: toBase64Url(randomBytes(SALT_BYTES)) };
  const pk = await deriveKey(passphrase, kdf);
  return { kdf, wrap: await wrap(pk, vaultKey, wrapAad(userId, 'passphrase', keyVersion)) };
}

export interface NewVault {
  /** Raw vault key: store it only in an OS keychain / SecretStorage, or import it as non-extractable. */
  vaultKey: Uint8Array;
  /** Show once; the user must save it. */
  recoveryKey: string;
  record: VaultRecord;
}

/** First sign-in, or "Rotate vault key" (pass the next key version). */
export async function createVault(userId: string, passphrase: string, keyVersion = 1): Promise<NewVault> {
  const vaultKey = randomBytes(KEY_BYTES);
  const recoveryRaw = randomBytes(KEY_BYTES);
  const { kdf, wrap: wrap_passphrase } = await passphraseWrap(userId, vaultKey, passphrase, keyVersion);
  const wrap_recovery = await wrap(recoveryRaw, vaultKey, wrapAad(userId, 'recovery', keyVersion));
  return {
    vaultKey,
    recoveryKey: encodeRecoveryKey(recoveryRaw),
    record: { key_version: keyVersion, kdf, wrap_passphrase, wrap_recovery },
  };
}

export async function unlockWithPassphrase(
  record: VaultRecord,
  userId: string,
  passphrase: string,
): Promise<Uint8Array> {
  const pk = await deriveKey(passphrase, record.kdf);
  return unwrap(pk, record.wrap_passphrase, wrapAad(userId, 'passphrase', record.key_version));
}

export async function unlockWithRecoveryKey(
  record: VaultRecord,
  userId: string,
  recoveryKey: string,
): Promise<Uint8Array> {
  return unwrap(
    decodeRecoveryKey(recoveryKey),
    record.wrap_recovery,
    wrapAad(userId, 'recovery', record.key_version),
  );
}

/** Passphrase change from an unlocked device: new salt and wrap; items and the recovery wrap stay valid. */
export async function changePassphrase(
  record: VaultRecord,
  userId: string,
  vaultKey: Uint8Array,
  newPassphrase: string,
): Promise<VaultRecord> {
  const { kdf, wrap: wrap_passphrase } = await passphraseWrap(
    userId,
    vaultKey,
    newPassphrase,
    record.key_version,
  );
  return { ...record, kdf, wrap_passphrase };
}

/** A new recovery key from an unlocked device: a fresh recovery wrap; the passphrase wrap and items stay valid. */
export async function newRecoveryKey(
  record: VaultRecord,
  userId: string,
  vaultKey: Uint8Array,
): Promise<{ record: VaultRecord; recoveryKey: string }> {
  const recoveryRaw = randomBytes(KEY_BYTES);
  const wrap_recovery = await wrap(recoveryRaw, vaultKey, wrapAad(userId, 'recovery', record.key_version));
  const recoveryKey = encodeRecoveryKey(recoveryRaw);
  recoveryRaw.fill(0);
  return { record: { ...record, wrap_recovery }, recoveryKey };
}

/** Import the raw vault key for item encryption. Browsers must keep `extractable` false. */
export function importVaultKey(raw: Uint8Array, extractable = false): Promise<CryptoKey> {
  return importAesKey(raw, extractable);
}

export async function encryptItem(
  vaultKey: CryptoKey,
  ctx: ItemContext,
  plaintext: ItemPlaintext,
): Promise<Uint8Array> {
  const sealed = await sealRandom(vaultKey, utf8(JSON.stringify(plaintext)), itemAad(ctx));
  if (sealed.length > MAX_ITEM_CIPHERTEXT_BYTES) {
    throw new CryptoError('too_large', `item ciphertext exceeds ${MAX_ITEM_CIPHERTEXT_BYTES} bytes`);
  }
  return sealed;
}

export async function decryptItem(
  vaultKey: CryptoKey,
  ctx: ItemContext,
  sealed: Uint8Array,
): Promise<ItemPlaintext> {
  const parsed: unknown = JSON.parse(fromUtf8(await open(vaultKey, sealed, itemAad(ctx))));
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as ItemPlaintext).kind !== 'string' ||
    !Number.isInteger((parsed as ItemPlaintext).schema_version) ||
    !('data' in parsed)
  ) {
    throw new CryptoError('bad_format', 'item plaintext has the wrong shape');
  }
  return parsed as ItemPlaintext;
}
