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
  await db
    .insert(s.userSettings)
    .values({ userId: 'u1', document: '{"format":1}', version: 1, updatedAt: 10 });
  await db
    .insert(s.providerKey)
    .values({ userId: 'u1', ref: 'c-groq', sealed: 'k1.AQID', hint: 'x9Qz', updatedAt: 10 });
  await db
    .insert(s.usageMonth)
    .values({ userId: 'u1', month: '2026-11', data: '{}', version: 1, updatedAt: 10 });
  const [doc] = await db.select().from(s.userSettings).where(eq(s.userSettings.userId, 'u1'));
  expect(doc).toMatchObject({ document: '{"format":1}', version: 1 });

  // One key per (user, ref), one usage row per (user, month).
  await expect(
    Promise.resolve().then(() =>
      db
        .insert(s.providerKey)
        .values({ userId: 'u1', ref: 'c-groq', sealed: 'k1.x', hint: 'abcd', updatedAt: 11 }),
    ),
  ).rejects.toThrow();
  await expect(
    Promise.resolve().then(() =>
      db
        .insert(s.usageMonth)
        .values({ userId: 'u1', month: '2026-11', data: '{}', version: 1, updatedAt: 11 }),
    ),
  ).rejects.toThrow();

  // Deleting the user removes every row that belongs to them (doc/05: account deletion).
  await db.delete(s.user).where(eq(s.user.id, 'u1'));
  expect(await db.select().from(s.userSettings)).toHaveLength(0);
  expect(await db.select().from(s.providerKey)).toHaveLength(0);
  expect(await db.select().from(s.usageMonth)).toHaveLength(0);

  // Fixed-window counters: one atomic upsert per event, a fresh count per window, old windows purged.
  const hour = 3_600_000;
  const t = Date.parse('2026-11-28T10:15:00Z');
  expect(await bumpCounter(db, 'signup:a', hour, t)).toBe(1);
  expect(await bumpCounter(db, 'signup:a', hour, t + 60_000)).toBe(2);
  expect(await bumpCounter(db, 'signup:b', hour, t)).toBe(1);
  expect(await bumpCounter(db, 'signup:a', hour, t + hour)).toBe(1);
  await purgeCountersQuery(db, t - (t % hour) + hour);
  expect((await db.select().from(s.rateCounter)).map((r) => r.count)).toEqual([1]);
}
