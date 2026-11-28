// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { it } from 'vitest';
import { exerciseSchema } from './exercise.js';

const dir = new URL('../migrations/server/', import.meta.url);

it('server migrations apply to SQLite and the schema behaves', async () => {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON'); // SQLite leaves FKs off by default; the Node adapter must do this too.
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  }
  await exerciseSchema(drizzle(sqlite));
});
