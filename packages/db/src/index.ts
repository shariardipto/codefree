// SPDX-License-Identifier: Apache-2.0
// @codefree/db: Drizzle schemas (server and, from P1-05, client) and migrations (doc/08-data-api.md).
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import type * as schema from './server/schema.js';

export * as serverSchema from './server/schema.js';

/** Drizzle handle for the server schema. D1 is async, better-sqlite3 is sync; both are awaitable. */
// biome-ignore lint/suspicious/noExplicitAny: the run-result type differs per driver.
export type ServerDb = BaseSQLiteDatabase<'sync' | 'async', any, typeof schema>;

export { runAtomic } from './server/atomic.js';
export { bumpCounter, bumpCounterQuery, purgeCountersQuery, windowStartOf } from './server/counters.js';
