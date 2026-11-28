// SPDX-License-Identifier: Apache-2.0
// Run with `pnpm --filter @codefree/db test:bun`: the client schema on bun:sqlite, the driver the CLI uses.
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { clientSchema } from '../src/client/index.js';
import { clientMigrationsDir } from '../src/node.js';
import { exerciseClientSchema } from './client-exercise.js';

declare const Bun: { version: string };

const sqlite = new Database(':memory:');
sqlite.run('PRAGMA foreign_keys = ON');
const db = drizzle(sqlite, { schema: clientSchema });
migrate(db, { migrationsFolder: clientMigrationsDir });
await exerciseClientSchema(db);
console.log(`client schema OK on bun:sqlite (Bun ${Bun.version})`);
