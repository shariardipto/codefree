// SPDX-License-Identifier: Apache-2.0
// The sync server suite, plus two real engines syncing through it: one set of expectations for SQLite and D1.
import { type ServerDb, serverSchema as s } from '@codefree/db';
import { CodefreeError } from '@codefree/shared';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  type LocalRecord,
  MemorySyncStore,
  type PushItem,
  SyncEngine,
  type SyncTransport,
} from '../src/index.js';
import { counterOf, DEFAULT_PUSH_LIMITS, pullChanges, pushItems } from '../src/server/index.js';
import { ManualTimers } from './fakes.js';

const NOW = Date.parse('2026-11-29T10:00:00Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const b64 = (bytes: number[]) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const item = (n: number, updated_at: number, payload: number[] = [n, n, n]): PushItem => ({
  item_id: id(n),
  updated_at,
  deleted: false,
  ciphertext: b64(payload),
});
const tombstone = (n: number, updated_at: number): PushItem => ({
  item_id: id(n),
  updated_at,
  deleted: true,
  ciphertext: null,
});

async function seedUser(db: ServerDb, userId: string) {
  const now = new Date(NOW);
  await db.insert(s.user).values({
    id: userId,
    name: 'U',
    email: `${userId}@example.com`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CodefreeError);
  return (err as CodefreeError).code;
}

export function serverSuite(runtime: string, freshDb: () => Promise<ServerDb>) {
  describe(`sync server on ${runtime}`, () => {
    it('assigns increasing revisions and pulls them back in order', async () => {
      const db = await freshDb();
      await seedUser(db, 'p1');
      const first = await pushItems(db, {
        userId: 'p1',
        deviceId: 'dev-a',
        items: [item(1, 10), item(2, 10)],
        now: NOW,
      });
      expect(first).toEqual({
        rev: 2,
        changed: true,
        results: [
          { item_id: id(1), status: 'ok', rev: 1 },
          { item_id: id(2), status: 'ok', rev: 2 },
        ],
      });
      await pushItems(db, { userId: 'p1', deviceId: 'dev-a', items: [item(1, 20)], now: NOW });
      const pulled = await pullChanges(db, 'p1', 0, 200);
      expect(pulled.rev).toBe(3);
      expect(pulled.items.map((i) => [i.item_id, i.rev])).toEqual([
        [id(2), 2],
        [id(1), 3],
      ]);
      expect((await pullChanges(db, 'p1', 2, 1)).items.map((i) => i.rev)).toEqual([3]);
      const page = await pullChanges(db, 'p1', 0, 1);
      expect(page).toMatchObject({ rev: 2, more: true });
      expect(await counterOf(db, 'p1')).toMatchObject({ rev: 3, items: 2, bytes: 6 });
    });

    it('lets the last write win, breaks ties by device id, and returns the current copy when stale', async () => {
      const db = await freshDb();
      await seedUser(db, 'p2');
      await pushItems(db, { userId: 'p2', deviceId: 'dev-m', items: [item(1, 100, [1])], now: NOW });
      const older = await pushItems(db, {
        userId: 'p2',
        deviceId: 'dev-z',
        items: [item(1, 99, [2])],
        now: NOW,
      });
      expect(older.changed).toBe(false);
      expect(older.results[0]).toMatchObject({
        status: 'stale',
        current: { updated_at: 100, device_id: 'dev-m', ciphertext: b64([1]) },
      });
      const tieLow = await pushItems(db, {
        userId: 'p2',
        deviceId: 'dev-a',
        items: [item(1, 100, [3])],
        now: NOW,
      });
      expect(tieLow.results[0]?.status).toBe('stale');
      const tieHigh = await pushItems(db, {
        userId: 'p2',
        deviceId: 'dev-z',
        items: [item(1, 100, [4])],
        now: NOW,
      });
      expect(tieHigh.results[0]).toMatchObject({ status: 'ok', rev: 2 });
    });

    it('stores deletions as tombstones and keeps the item and byte counts right', async () => {
      const db = await freshDb();
      await seedUser(db, 'p3');
      await pushItems(db, {
        userId: 'p3',
        deviceId: 'd',
        items: [item(1, 10, [1, 2, 3, 4]), item(2, 10, [1])],
        now: NOW,
      });
      await pushItems(db, { userId: 'p3', deviceId: 'd', items: [tombstone(1, 11)], now: NOW });
      expect(await counterOf(db, 'p3')).toMatchObject({ items: 1, bytes: 1 });
      const pulled = await pullChanges(db, 'p3', 2, 200);
      expect(pulled.items).toEqual([
        { item_id: id(1), rev: 3, updated_at: 11, deleted: true, ciphertext: null, device_id: 'd' },
      ]);
      await pushItems(db, { userId: 'p3', deviceId: 'd', items: [item(1, 12, [9, 9])], now: NOW });
      expect(await counterOf(db, 'p3')).toMatchObject({ items: 2, bytes: 3 });
    });

    it('enforces item size, item count, storage, pushes per hour and clock skew', async () => {
      const db = await freshDb();
      await seedUser(db, 'p4');
      const limits = {
        ...DEFAULT_PUSH_LIMITS,
        itemsPerUser: 2,
        storageBytesPerUser: 10,
        itemBytes: 6,
        pushesPerHour: 4,
      };
      const push = (items: PushItem[], now = NOW) =>
        pushItems(db, { userId: 'p4', deviceId: 'd', items, now, limits });
      expect(await errorCode(push([item(1, 10, [1, 2, 3, 4, 5, 6, 7])]))).toBe('item_too_large');
      expect(await errorCode(push([item(1, NOW + 2 * 3_600_000)]))).toBe('invalid_request');
      await push([item(1, 10, [1, 2, 3, 4, 5]), item(2, 10, [1])]);
      expect(await errorCode(push([item(3, 10, [1])]))).toBe('quota_exceeded');
      expect(await errorCode(push([item(2, 11, [1, 2, 3, 4, 5, 6])]))).toBe('quota_exceeded'); // 5 + 6 > 10 bytes
      await push([item(2, 12, [1, 2])]);
      await push([tombstone(1, 13)]);
      await push([item(3, 14, [1])]); // a deletion freed a slot
      const limited = await push([item(3, 15, [2])]).catch((e: unknown) => e);
      expect(limited).toMatchObject({ code: 'rate_limited' });
      expect((limited as CodefreeError).retryAfter).toBe(3_600);
      await push([item(3, 16, [3])], NOW + 3_600_000); // the next hour
    });

    it('keeps the newer item and unique revisions when two pushes race', async () => {
      const db = await freshDb();
      await seedUser(db, 'p5');
      const [a, b] = await Promise.all([
        pushItems(db, { userId: 'p5', deviceId: 'dev-a', items: [item(1, 200, [2]), item(2, 1)], now: NOW }),
        pushItems(db, { userId: 'p5', deviceId: 'dev-b', items: [item(1, 100, [1]), item(3, 1)], now: NOW }),
      ]);
      const rows = await db.select().from(s.syncItem).where(eq(s.syncItem.userId, 'p5'));
      expect(rows.find((r) => r.itemId === id(1))?.updatedAt).toBe(200);
      const revs = rows.map((r) => r.rev);
      expect(new Set(revs).size).toBe(revs.length);
      const older = b.results[0];
      // Either the older push lost the race outright (stale), or it landed first and was overwritten.
      if (older?.status === 'ok') expect(older.rev).toBeLessThan(a.results[0]?.rev ?? 0);
      else expect(older).toMatchObject({ status: 'stale', current: { updated_at: 200 } });
    });

    it('two devices editing the same item converge on the newest edit', async () => {
      const db = await freshDb();
      await seedUser(db, 'p6');
      const timers = new ManualTimers(NOW);
      const device = (deviceId: string) => {
        const store = new MemorySyncStore();
        const transport: SyncTransport = {
          pull: (since) => pullChanges(db, 'p6', since, 200),
          push: async (items) => {
            const out = await pushItems(db, { userId: 'p6', deviceId, items, now: timers.now() });
            return { rev: out.rev, results: out.results };
          },
        };
        const edit = async (n: number, updated_at: number, text: string) => {
          const record: LocalRecord = {
            item_id: id(n),
            updated_at,
            deleted: false,
            ciphertext: text,
            device_id: deviceId,
          };
          await store.put(record, true);
        };
        return { store, edit, engine: new SyncEngine({ store, transport, timers }) };
      };
      const a = device('dev-a');
      const b = device('dev-b');

      // Both start from the same item, then edit it offline.
      await a.edit(1, 100, 'AAAA');
      await a.engine.sync();
      await b.engine.sync();
      await a.edit(1, 300, 'QUFB'); // A's edit is newer
      await b.edit(1, 200, 'QkJC');
      await b.edit(2, 200, 'Qg');
      await b.engine.sync(); // B pushes first and wins for now
      await a.engine.sync(); // A's newer edit then wins
      await b.engine.sync(); // B catches up
      await a.engine.sync(); // A pulls its own push back (pushes don't advance lastRev)

      for (const d of [a, b]) {
        const one = await d.store.get(id(1));
        expect(one?.record).toMatchObject({ updated_at: 300, ciphertext: 'QUFB', device_id: 'dev-a' });
        expect(one?.pending).toBe(false);
        expect((await d.store.get(id(2)))?.record.ciphertext).toBe('Qg');
        expect(await d.store.pending(10)).toEqual([]);
      }
      expect(await a.store.lastRev()).toBe(await b.store.lastRev());
    });
  });
}
