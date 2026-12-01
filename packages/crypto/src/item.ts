// SPDX-License-Identifier: Apache-2.0
// Values sealed at rest on a device (doc/06-crypto.md, keys at rest): AES-256-GCM under a 32-byte key, with the user,
// the value's id and the key version bound into the AAD. MAINTAINER REVIEW REQUIRED for every change.
import { importAesKey, open, sealRandom } from './aead.js';
import { fromUtf8, utf8 } from './encoding.js';
import { CryptoError } from './errors.js';

export const MAX_ITEM_CIPHERTEXT_BYTES = 16 * 1024;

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

export const itemAad = (ctx: ItemContext) =>
  utf8(`codefree:item:v1:${ctx.userId}:${ctx.itemId}:${ctx.keyVersion}`);

/** Imports a raw 32-byte key for sealing items. Keep `extractable` false. */
export function importItemKey(raw: Uint8Array, extractable = false): Promise<CryptoKey> {
  return importAesKey(raw, extractable);
}

export async function encryptItem(
  key: CryptoKey,
  ctx: ItemContext,
  plaintext: ItemPlaintext,
): Promise<Uint8Array> {
  const sealed = await sealRandom(key, utf8(JSON.stringify(plaintext)), itemAad(ctx));
  if (sealed.length > MAX_ITEM_CIPHERTEXT_BYTES) {
    throw new CryptoError('too_large', `item ciphertext exceeds ${MAX_ITEM_CIPHERTEXT_BYTES} bytes`);
  }
  return sealed;
}

export async function decryptItem(
  key: CryptoKey,
  ctx: ItemContext,
  sealed: Uint8Array,
): Promise<ItemPlaintext> {
  const parsed: unknown = JSON.parse(fromUtf8(await open(key, sealed, itemAad(ctx))));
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
