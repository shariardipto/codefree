// SPDX-License-Identifier: Apache-2.0
// Same assertions against D1 (workerd) and better-sqlite3 (Node): the schema must behave identically.
import { eq } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { expect } from 'vitest';
import { bumpCounter, purgeCountersQuery } from '../src/server/counters.js';
import * as s from '../src/server/schema.js';

// biome-ignore lint/suspicious/noExplicitAny: works across the sync (better-sqlite3) and async (D1) drivers.
type AnyDb = BaseSQLiteDatabase<any, any>;

export async function exerciseSchema(db: AnyDb): Promise<void> {
  const now = new Date('2026-11-28T00:00:00Z');
  await db.insert(s.user).values({
    id: 'u1',
    name: 'Ada',
    email: 'ada@example.com',
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(s.vaultKey).values({
    userId: 'u1',
    keyVersion: 1,
    kdf: { alg: 'argon2id', m: 65536, t: 3, p: 1, salt: 'AAECAwQFBgcICQoLDA0ODw' },
    wrapPassphrase: 'wp',
    wrapRecovery: 'wr',
    updatedAt: now.getTime(),
  });
  const cipher = Uint8Array.from([1, 0, 2, 255, 128]);
  await db.insert(s.syncItem).values([
    {
      userId: 'u1',
      itemId: 'i1',
      rev: 1,
      updatedAt: 10,
      size: cipher.length,
      ciphertext: cipher,
      deviceId: 'd1',
    },
    {
      userId: 'u1',
      itemId: 'i2',
      rev: 2,
      updatedAt: 11,
      size: 0,
      deleted: true,
      ciphertext: null,
      deviceId: 'd1',
    },
  ]);
  await db.insert(s.syncCounter).values({ userId: 'u1', rev: 2, items: 1, bytes: cipher.length });

  const items = await db.select().from(s.syncItem).where(eq(s.syncItem.userId, 'u1')).orderBy(s.syncItem.rev);
  expect(items).toHaveLength(2);
  expect(Array.from(items[0]?.ciphertext ?? [])).toEqual(Array.from(cipher));
  expect(items[1]).toMatchObject({ deleted: true, ciphertext: null });

  const [vk] = await db.select().from(s.vaultKey).where(eq(s.vaultKey.userId, 'u1'));
  expect(vk?.kdf).toMatchObject({ alg: 'argon2id', m: 65536 });

  // Duplicate (user_id, item_id) must be rejected by the primary key.
  await expect(
    Promise.resolve().then(() =>
      db
        .insert(s.syncItem)
        .values({ userId: 'u1', itemId: 'i1', rev: 3, updatedAt: 12, size: 0, deviceId: 'd1' }),
    ),
  ).rejects.toThrow();

  // Deleting the user removes every row that belongs to them (doc/05: account deletion).
  await db.delete(s.user).where(eq(s.user.id, 'u1'));
  expect(await db.select().from(s.syncItem)).toHaveLength(0);
  expect(await db.select().from(s.vaultKey)).toHaveLength(0);
  expect(await db.select().from(s.syncCounter)).toHaveLength(0);

  // Fixed-window counters: one atomic upsert per event, a fresh count per window, old windows purged.
  const hour = 3_600_000;
  const t = Date.parse('2026-11-28T10:15:00Z');
  expect(await bumpCounter(db, 'push:u2', hour, t)).toBe(1);
  expect(await bumpCounter(db, 'push:u2', hour, t + 60_000)).toBe(2);
  expect(await bumpCounter(db, 'push:u3', hour, t)).toBe(1);
  expect(await bumpCounter(db, 'push:u2', hour, t + hour)).toBe(1);
  await purgeCountersQuery(db, t - (t % hour) + hour);
  expect((await db.select().from(s.rateCounter)).map((r) => r.count)).toEqual([1]);
}
