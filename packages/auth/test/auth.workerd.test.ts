// SPDX-License-Identifier: Apache-2.0

import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { serverSchema } from '@codefree/db';
import { drizzle } from 'drizzle-orm/d1';
import { authSuite } from './auth.suite.js';

let migrated = false;

// D1 storage lives for the whole file, so tests use their own users rather than a fresh database.
authSuite('workerd (D1)', async () => {
  if (!migrated) {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    migrated = true;
  }
  await env.DB.exec('DELETE FROM connect_code');
  return drizzle(env.DB, { schema: serverSchema });
});
