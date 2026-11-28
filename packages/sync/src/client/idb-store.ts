// SPDX-License-Identifier: Apache-2.0
// SyncStore over the web app's IndexedDB (the same rows as the SQLite store). REVIEW REQUIRED.
import type { ClientIdb, ClientRows } from '@codefree/db/client';
import type { LocalRecord, SyncStore } from './engine.js';

const LAST_REV = 'last_rev';

const toRecord = (row: ClientRows['sync_record']): LocalRecord => ({
  item_id: row.itemId,
  updated_at: row.updatedAt,
  deleted: row.deleted,
  ciphertext: row.ciphertext,
  device_id: row.deviceId,
});

const toRow = (record: LocalRecord): ClientRows['sync_record'] => ({
  itemId: record.item_id,
  updatedAt: record.updated_at,
  deleted: record.deleted,
  ciphertext: record.ciphertext,
  deviceId: record.device_id,
});

/** Calls `then` with the highest outbox seq (0 when empty), inside the given transaction. */
function withMaxSeq(outbox: IDBObjectStore, then: (max: number) => void): void {
  const request = outbox.index('seq').openCursor(null, 'prev');
  request.onsuccess = () => then((request.result?.value as ClientRows['outbox'] | undefined)?.seq ?? 0);
}

export class IndexedDbSyncStore implements SyncStore {
  constructor(private readonly idb: ClientIdb) {}

  async lastRev(): Promise<number> {
    const row = await this.idb.get('meta', LAST_REV);
    return typeof row?.value === 'number' ? row.value : 0;
  }

  async setLastRev(rev: number): Promise<void> {
    await this.idb.put('meta', { key: LAST_REV, value: rev });
  }

  async get(itemId: string) {
    const row = await this.idb.get('sync_record', itemId);
    if (!row) return undefined;
    return { record: toRecord(row), pending: (await this.idb.get('outbox', itemId)) !== undefined };
  }

  async put(record: LocalRecord, pending: boolean): Promise<void> {
    await this.idb.atomic(['sync_record', 'outbox'], (tx) => {
      tx.objectStore('sync_record').put(toRow(record));
      const outbox = tx.objectStore('outbox');
      if (!pending) {
        outbox.delete(record.item_id);
        return;
      }
      withMaxSeq(outbox, (max) => outbox.put({ itemId: record.item_id, seq: max + 1 }));
    });
  }

  async pending(limit: number): Promise<LocalRecord[]> {
    const queued = await this.idb.list('outbox', { index: 'seq', limit });
    const records: LocalRecord[] = [];
    for (const entry of queued) {
      const row = await this.idb.get('sync_record', entry.itemId);
      if (row) records.push(toRecord(row));
    }
    return records;
  }

  async clear(): Promise<void> {
    await this.idb.atomic(['sync_record', 'outbox'], (tx) => {
      tx.objectStore('outbox').clear();
      tx.objectStore('sync_record').clear();
    });
  }

  async markAllPending(): Promise<void> {
    await this.idb.atomic(['sync_record', 'outbox'], (tx) => {
      const outbox = tx.objectStore('outbox');
      const records = tx.objectStore('sync_record').getAll();
      records.onsuccess = () => {
        const queuedKeys = outbox.getAllKeys();
        queuedKeys.onsuccess = () => {
          const queued = new Set(queuedKeys.result as string[]);
          withMaxSeq(outbox, (max) => {
            let seq = max;
            const missing = (records.result as Array<ClientRows['sync_record']>)
              .filter((r) => !queued.has(r.itemId))
              .sort((a, b) => a.updatedAt - b.updatedAt);
            for (const r of missing) outbox.put({ itemId: r.itemId, seq: ++seq });
          });
        };
      };
    });
  }
}
