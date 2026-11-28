// SPDX-License-Identifier: Apache-2.0
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { it } from 'vitest';
import { exerciseSchema } from './exercise.js';

it('server migrations apply to D1 and the schema behaves', async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await exerciseSchema(drizzle(env.DB));
});
