// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { it } from 'vitest';
import { clientSchema } from '../src/client/index.js';
import { clientMigrationsDir } from '../src/node.js';
import { exerciseClientSchema } from './client-exercise.js';

it('client migrations apply to SQLite (better-sqlite3) and the schema behaves', async () => {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema: clientSchema });
  migrate(db, { migrationsFolder: clientMigrationsDir });
  await exerciseClientSchema(db);
});
