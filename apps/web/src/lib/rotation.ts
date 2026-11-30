// SPDX-License-Identifier: Apache-2.0
// Rotate the vault key (doc/06-crypto.md, change and recovery). REVIEW REQUIRED. Web only: a new key under the
// same passphrase, every item re-encrypted, key_version + 1, and a new recovery key. Other devices unlock again.
// The order keeps every item readable by some key at every step:
//   1. check the passphrase, and that this browser can read every item;
//   2. re-encrypt everything in memory under the new key (nothing written yet);
//   3. keep the current key as "previous" in IndexedDB;
//   4. upload the new wraps (refused if another device rotated first);
//   5. write the re-encrypted records to the outbox, switch to the new key, drop "previous".
// If the page dies between 4 and 5, the next unlock finds "previous" and finishes the job (resumeRotation).
import { CryptoError, createVault, importVaultKey, unlockWithPassphrase } from '@codefree/crypto';
import { decryptItemData, encryptItemData, IndexedDbSyncStore, type ItemKeys } from '@codefree/sync';
import { api } from './api.js';
import { readItems } from './items.js';
import { clientIdb, forgetPreviousKey, keepPreviousKey, loadPreviousKey, saveVaultKey } from './store.js';
import { fetchVaultRecord, WrongSecretError } from './vault.js';

export interface Rotated {
  key: CryptoKey;
  keyVersion: number;
  recoveryKey: string;
  items: number;
}

export async function rotateVaultKey(keys: ItemKeys, passphrase: string, deviceId: string): Promise<Rotated> {
  const record = await fetchVaultRecord();
  if (!record) throw new Error('This account has no vault.');
  if (record.key_version !== keys.keyVersion)
    throw new Error('The vault key changed on another device. Reload, unlock, and try again.');
  try {
    (await unlockWithPassphrase(record, keys.userId, passphrase)).fill(0);
  } catch (error) {
    if (error instanceof CryptoError) throw new WrongSecretError('Wrong passphrase.');
    throw error;
  }
  const items = await readItems(keys);
  if (items.unreadable > 0)
    throw new Error(
      `${items.unreadable} synced items use another vault key, so they can't be re-encrypted. Lock and unlock, then try again.`,
    );

  const next = await createVault(keys.userId, passphrase, record.key_version + 1);
  const nextKeys: ItemKeys = {
    key: await importVaultKey(next.vaultKey, false),
    userId: keys.userId,
    keyVersion: next.record.key_version,
  };
  const rewritten: Array<{ itemId: string; ciphertext: string }> = [];
  for (const item of items.all)
    rewritten.push({
      itemId: item.itemId,
      ciphertext: await encryptItemData(nextKeys, item.itemId, item.kind, item.data),
    });

  await keepPreviousKey(keys);
  await api('/api/v1/vault', {
    method: 'PUT',
    body: { ...next.record, previous_key_version: record.key_version },
  });

  const store = new IndexedDbSyncStore(await clientIdb());
  const now = Date.now();
  for (const { itemId, ciphertext } of rewritten)
    await store.put(
      { item_id: itemId, updated_at: now, deleted: false, ciphertext, device_id: deviceId },
      true,
    );
  const key = await saveVaultKey(next.vaultKey, keys.userId, nextKeys.keyVersion); // wipes the raw bytes
  await forgetPreviousKey();
  return { key, keyVersion: nextKeys.keyVersion, recoveryKey: next.recoveryKey, items: rewritten.length };
}

/**
 * Finishes a rotation that stopped after the new wraps were uploaded: records still under the previous key are
 * re-encrypted under the current one and queued for push. Returns how many were fixed.
 */
export async function resumeRotation(keys: ItemKeys, deviceId: string): Promise<number> {
  const previous = await loadPreviousKey(keys.userId);
  if (!previous) return 0;
  if (previous.keyVersion >= keys.keyVersion) {
    await forgetPreviousKey(); // a rotation that never reached the server
    return 0;
  }
  const idb = await clientIdb();
  const store = new IndexedDbSyncStore(idb);
  let fixed = 0;
  for (const record of await idb.list('sync_record')) {
    if (record.deleted || !record.ciphertext) continue;
    try {
      await decryptItemData(keys, record.itemId, record.ciphertext);
      continue; // already under the current key
    } catch {
      // try the previous key
    }
    try {
      const item = await decryptItemData(previous, record.itemId, record.ciphertext);
      const ciphertext = await encryptItemData(keys, record.itemId, item.kind as never, item.data as never);
      await store.put(
        { item_id: record.itemId, updated_at: Date.now(), deleted: false, ciphertext, device_id: deviceId },
        true,
      );
      fixed += 1;
    } catch {
      // Neither key opens it: another device's change under an older key. It stays as it is.
    }
  }
  await forgetPreviousKey();
  return fixed;
}
