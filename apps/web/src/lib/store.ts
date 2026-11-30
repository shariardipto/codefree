// SPDX-License-Identifier: Apache-2.0
// This browser's IndexedDB (doc/08-data-api.md, client tables) and the unlocked vault key (doc/06-crypto.md): a
// non-extractable CryptoKey kept in IndexedDB until Lock or sign-out. The raw key bytes never stay in memory.
import { importVaultKey } from '@codefree/crypto';
import { type ClientIdb, openClientIdb, type StoreName } from '@codefree/db/client';

let opened: Promise<ClientIdb> | undefined;

export function clientIdb(): Promise<ClientIdb> {
  opened ??= openClientIdb();
  return opened;
}

const VAULT_KEY = 'vault_key';

export interface UnlockedKey {
  userId: string;
  keyVersion: number;
  key: CryptoKey;
}

/** The stored key, if it belongs to this account and vault version. */
export async function loadVaultKey(userId: string, keyVersion: number): Promise<CryptoKey | null> {
  const row = await (await clientIdb()).get('meta', VAULT_KEY);
  const value = row?.value as UnlockedKey | undefined;
  if (!value || value.userId !== userId || value.keyVersion !== keyVersion) return null;
  return value.key instanceof CryptoKey ? value.key : null;
}

/** Imports the raw key as non-extractable, keeps it, and wipes the bytes. */
export async function saveVaultKey(raw: Uint8Array, userId: string, keyVersion: number): Promise<CryptoKey> {
  const key = await importVaultKey(raw, false);
  raw.fill(0);
  await (await clientIdb()).put('meta', {
    key: VAULT_KEY,
    value: { userId, keyVersion, key } satisfies UnlockedKey,
  });
  return key;
}

const PREVIOUS_KEY = 'vault_key_previous';

/** Keeps the current key while a rotation is under way (lib/rotation.ts). */
export async function keepPreviousKey(keys: UnlockedKey): Promise<void> {
  const value: UnlockedKey = { userId: keys.userId, keyVersion: keys.keyVersion, key: keys.key };
  await (await clientIdb()).put('meta', { key: PREVIOUS_KEY, value });
}

export async function loadPreviousKey(userId: string): Promise<UnlockedKey | null> {
  const value = (await (await clientIdb()).get('meta', PREVIOUS_KEY))?.value as UnlockedKey | undefined;
  return value && value.userId === userId && value.key instanceof CryptoKey ? value : null;
}

export async function forgetPreviousKey(): Promise<void> {
  await (await clientIdb()).delete('meta', PREVIOUS_KEY);
}

export async function forgetVaultKey(): Promise<void> {
  await (await clientIdb()).delete('meta', VAULT_KEY);
}

/** Sign-out: nothing of the account stays in this browser. */
export async function clearEverything(): Promise<void> {
  const idb = await clientIdb();
  const stores = [...idb.db.objectStoreNames] as StoreName[];
  for (const store of stores) await idb.clear(store);
}
