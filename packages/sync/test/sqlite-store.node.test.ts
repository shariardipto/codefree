// SPDX-License-Identifier: Apache-2.0
import { clientSchema } from '@codefree/db/client';
import { clientMigrationsDir } from '@codefree/db/node';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { SqliteSyncStore } from '../src/index.js';
import { syncStoreContract } from './store-contract.js';

syncStoreContract('SQLite', async () => {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema: clientSchema });
  migrate(db, { migrationsFolder: clientMigrationsDir });
  return new SqliteSyncStore(db);
});
