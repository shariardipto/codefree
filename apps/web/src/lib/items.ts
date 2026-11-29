// SPDX-License-Identifier: Apache-2.0
// Synced items in the browser (doc/05-accounts-sync.md, items): the same formats as the CLI (@codefree/sync), read
// by decrypting IndexedDB's records in memory, written as pending records that sync pushes.
import {
  decryptItemData,
  encryptItemData,
  IndexedDbSyncStore,
  type ItemDataByKind,
  type ItemKeys,
  type ItemKind,
} from '@codefree/sync';
import { clientIdb } from './store.js';

export interface Item<K extends ItemKind = ItemKind> {
  itemId: string;
  kind: K;
  data: ItemDataByKind[K];
  updatedAt: number;
}

export interface Items {
  all: Item[];
  /** Records this key can't open (another vault key version). */
  unreadable: number;
  of<K extends ItemKind>(kind: K): Array<Item<K>>;
}

export async function readItems(keys: ItemKeys): Promise<Items> {
  const records = await (await clientIdb()).list('sync_record');
  const all: Item[] = [];
  let unreadable = 0;
  for (const record of records) {
    if (record.deleted || !record.ciphertext) continue;
    try {
      const item = await decryptItemData(keys, record.itemId, record.ciphertext);
      all.push({
        itemId: record.itemId,
        kind: item.kind as ItemKind,
        data: item.data as never,
        updatedAt: record.updatedAt,
      });
    } catch {
      unreadable += 1;
    }
  }
  return {
    all,
    unreadable,
    of: <K extends ItemKind>(kind: K) => all.filter((i): i is Item<K> => i.kind === kind),
  };
}

/** Writes an item (a new one, or a new version of `itemId`) as a pending record. Returns its id. */
export async function saveItem<K extends ItemKind>(
  keys: ItemKeys,
  deviceId: string,
  kind: K,
  data: ItemDataByKind[K],
  itemId: string = crypto.randomUUID(),
): Promise<string> {
  const ciphertext = await encryptItemData(keys, itemId, kind, data);
  await new IndexedDbSyncStore(await clientIdb()).put(
    { item_id: itemId, updated_at: Date.now(), deleted: false, ciphertext, device_id: deviceId },
    true,
  );
  return itemId;
}

export async function removeItem(deviceId: string, itemId: string): Promise<void> {
  await new IndexedDbSyncStore(await clientIdb()).put(
    { item_id: itemId, updated_at: Date.now(), deleted: true, ciphertext: null, device_id: deviceId },
    true,
  );
}
