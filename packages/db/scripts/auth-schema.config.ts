// SPDX-License-Identifier: Apache-2.0
// Better Auth config used ONLY to generate the Drizzle auth schema (`pnpm --filter @codefree/db gen:auth`).
// The runtime config lives in packages/auth and must list the same plugins and user fields.

import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { bearer } from 'better-auth/plugins';
import { deviceAuthorization } from 'better-auth/plugins/device-authorization';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';

export const auth = betterAuth({
  database: drizzleAdapter(drizzle(new Database(':memory:')), { provider: 'sqlite' }),
  telemetry: { enabled: false },
  socialProviders: {
    google: { clientId: 'schema-gen', clientSecret: 'schema-gen' },
    github: { clientId: 'schema-gen', clientSecret: 'schema-gen' },
  },
  session: { expiresIn: 60 * 60 * 24 * 60, updateAge: 60 * 60 * 24 },
  user: {
    additionalFields: {
      blockedAt: { type: 'date', required: false, input: false },
      shard: { type: 'number', required: false, defaultValue: 0, input: false },
    },
  },
  plugins: [bearer(), deviceAuthorization({ expiresIn: '30m', interval: '5s' })],
});
