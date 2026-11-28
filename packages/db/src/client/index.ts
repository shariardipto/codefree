// SPDX-License-Identifier: Apache-2.0
// @codefree/db/client: the client schema (SQLite) and its IndexedDB mirror (doc/08-data-api.md, client tables).
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import type * as schema from './schema.js';

export {
  CLIENT_IDB_STORES,
  CLIENT_IDB_VERSION,
  ClientIdb,
  type ClientRows,
  type ListOptions,
  openClientIdb,
  type PlaygroundEntry,
  type StoreName,
} from './idb.js';
export * as clientSchema from './schema.js';

/** Drizzle handle for the client schema: bun:sqlite in the CLI, better-sqlite3 in Node tests. */
// biome-ignore lint/suspicious/noExplicitAny: the run-result type differs per driver.
export type ClientDb = BaseSQLiteDatabase<'sync' | 'async', any, typeof schema>;
