// SPDX-License-Identifier: Apache-2.0
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { serverSchema } from '@codefree/db';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach } from 'vitest';
import worker from '../src/entry.worker.js';
import { accountSuite } from './account.suite.js';
import { apiSuite, type Harness } from './api.suite.js';
import { settingsSuite } from './settings.suite.js';
import { usageSuite } from './usage.suite.js';

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const harness = (): Harness => ({
  fetch: async (request) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  },
  db: () => drizzle(env.DB, { schema: serverSchema }),
});
apiSuite('workerd', harness);
accountSuite('workerd', harness);
settingsSuite('workerd', harness);
usageSuite('workerd', harness);
