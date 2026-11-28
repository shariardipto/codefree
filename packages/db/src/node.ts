// SPDX-License-Identifier: Apache-2.0
// Node-only helpers (Docker build, CLI). Not for Workers.
import { fileURLToPath } from 'node:url';

/** Folder with the server migrations, for drizzle's better-sqlite3 migrator. */
export const serverMigrationsDir = fileURLToPath(new URL('../migrations/server', import.meta.url));

/** Folder with the client migrations (the CLI's SQLite file). */
export const clientMigrationsDir = fileURLToPath(new URL('../migrations/client', import.meta.url));
