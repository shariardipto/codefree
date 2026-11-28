// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from 'node:fs';
import { serverSchema } from '@codefree/db';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { serverSuite } from './server.suite.js';

const dir = new URL('../../db/migrations/server/', import.meta.url);
const migrations = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, dir), 'utf8'));

serverSuite('node (SQLite)', async () => {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  for (const sql of migrations) sqlite.exec(sql);
  return drizzle(sqlite, { schema: serverSchema });
});
