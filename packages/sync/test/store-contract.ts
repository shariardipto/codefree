// SPDX-License-Identifier: Apache-2.0
// What every SyncStore must do; run against the memory, SQLite and IndexedDB stores.
import { describe, expect, it } from 'vitest';
import type { LocalRecord, SyncStore } from '../src/index.js';

const record = (n: number, updated_at: number, extra: Partial<LocalRecord> = {}): LocalRecord => ({
  item_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  updated_at,
  deleted: false,
  ciphertext: `c${n}`,
  device_id: 'dev',
  ...extra,
});
const ids = (records: LocalRecord[]) => records.map((r) => Number(r.item_id.slice(-4)));

export function syncStoreContract(name: string, makeStore: () => Promise<SyncStore>) {
  describe(`${name} SyncStore`, () => {
    it('remembers the last revision', async () => {
      const store = await makeStore();
      expect(await store.lastRev()).toBe(0);
      await store.setLastRev(41);
      await store.setLastRev(42);
      expect(await store.lastRev()).toBe(42);
    });

    it('stores records with or without a pending change, and replaces them', async () => {
      const store = await makeStore();
      await store.put(record(1, 10), true);
      await store.put(record(2, 10, { deleted: true, ciphertext: null }), false);
      expect(await store.get(record(1, 0).item_id)).toEqual({ record: record(1, 10), pending: true });
      expect(await store.get(record(2, 0).item_id)).toEqual({
        record: record(2, 10, { deleted: true, ciphertext: null }),
        pending: false,
      });
      expect(await store.get(record(9, 0).item_id)).toBeUndefined();
      await store.put(record(1, 20, { ciphertext: 'newer' }), false);
      expect(await store.get(record(1, 0).item_id)).toEqual({
        record: record(1, 20, { ciphertext: 'newer' }),
        pending: false,
      });
    });

    it('lists the outbox oldest change first; a new change moves an item to the back', async () => {
      const store = await makeStore();
      for (const n of [1, 2, 3]) await store.put(record(n, n), true);
      expect(ids(await store.pending(10))).toEqual([1, 2, 3]);
      await store.put(record(1, 9), true);
      expect(ids(await store.pending(10))).toEqual([2, 3, 1]);
      expect(ids(await store.pending(2))).toEqual([2, 3]);
      await store.put(record(2, 2), false);
      expect(ids(await store.pending(10))).toEqual([3, 1]);
    });

    it('clears everything, and can queue every record again (oldest first)', async () => {
      const store = await makeStore();
      await store.put(record(1, 30), false);
      await store.put(record(2, 10), false);
      await store.put(record(3, 20), true);
      await store.markAllPending();
      expect(ids(await store.pending(10))).toEqual([3, 2, 1]);
      await store.clear();
      expect(await store.pending(10)).toEqual([]);
      expect(await store.get(record(1, 0).item_id)).toBeUndefined();
    });
  });
}
