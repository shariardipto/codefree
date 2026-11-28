// SPDX-License-Identifier: Apache-2.0
// Atomic multi-statement writes (doc/08-data-api.md: writes go through batch()).
// On D1, batch() runs the statements as one transaction. On better-sqlite3 (Node), they run inside
// BEGIN IMMEDIATE … COMMIT behind a per-database lock, so no other atomic write interleaves, and a failure rolls
// everything back.
import { sql } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

// biome-ignore lint/suspicious/noExplicitAny: works with any driver's run result.
type AnySqliteDb = BaseSQLiteDatabase<'sync' | 'async', any, any>;
type Query = PromiseLike<unknown>;

const locks = new WeakMap<object, Promise<void>>();

/** Runs `queries` all-or-nothing and returns each one's result (rows for queries with RETURNING). */
export async function runAtomic(db: AnySqliteDb, queries: [Query, ...Query[]]): Promise<unknown[]> {
  const batch = (db as { batch?: (q: Query[]) => Promise<unknown[]> }).batch;
  if (typeof batch === 'function') return batch.call(db, queries);

  const previous = locks.get(db) ?? Promise.resolve();
  let release: () => void = () => {};
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  locks.set(
    db,
    previous.then(() => mine),
  );
  await previous;
  try {
    await db.run(sql`BEGIN IMMEDIATE`);
    try {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      await db.run(sql`COMMIT`);
      return results;
    } catch (error) {
      await db.run(sql`ROLLBACK`);
      throw error;
    }
  } finally {
    release();
  }
}
