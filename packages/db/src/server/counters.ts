// SPDX-License-Identifier: Apache-2.0
// Fixed-window counters in `rate_counter` (doc/05-accounts-sync.md, quotas): exact limits for rare or already-paid
// writes. One atomic upsert per event.
import { lt, sql } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { rateCounter } from './schema.js';

// biome-ignore lint/suspicious/noExplicitAny: works with any driver's run result.
type AnySqliteDb = BaseSQLiteDatabase<'sync' | 'async', any, any>;

export const windowStartOf = (now: number, windowMs: number): number => now - (now % windowMs);

/** The statement that adds one to `key`'s current window and returns the new count; usable inside a D1 batch. */
export function bumpCounterQuery(db: AnySqliteDb, key: string, windowMs: number, now: number) {
  return db
    .insert(rateCounter)
    .values({ key, windowStart: windowStartOf(now, windowMs), count: 1 })
    .onConflictDoUpdate({
      target: [rateCounter.key, rateCounter.windowStart],
      set: { count: sql`${rateCounter.count} + 1` },
    })
    .returning({ count: rateCounter.count });
}

/** Adds one to `key`'s current window and returns the new count. */
export async function bumpCounter(
  db: AnySqliteDb,
  key: string,
  windowMs: number,
  now: number,
): Promise<number> {
  const [row] = await bumpCounterQuery(db, key, windowMs, now);
  return row?.count ?? 1;
}

/** Deletes windows that ended before `before`. */
export function purgeCountersQuery(db: AnySqliteDb, before: number) {
  return db.delete(rateCounter).where(lt(rateCounter.windowStart, before));
}
