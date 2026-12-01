import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { WORKERD_COMPATIBILITY_DATE } from '../../vitest.neutral.js';

const migrations = fileURLToPath(new URL('../../packages/db/migrations/server', import.meta.url));

// One API suite (test/api.suite.ts), two runtimes: workerd with D1 + Durable Objects, and Node with SQLite.
export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: 'node', include: ['test/**/*.node.test.ts'] } },
      {
        extends: true,
        plugins: [
          cloudflareTest(async () => ({
            main: './src/entry.worker.ts',
            miniflare: {
              compatibilityDate: WORKERD_COMPATIBILITY_DATE,
              d1Databases: ['DB'],
              durableObjects: { SYNC_HUB: 'SyncHub' },
              ratelimits: { RL_PULL: { namespace_id: '1001', simple: { limit: 20, period: 60 as const } } },
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations(migrations),
                BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-0123456789',
                BETTER_AUTH_URL: 'http://localhost',
                GOOGLE_CLIENT_ID: 'test-google-id',
                GOOGLE_CLIENT_SECRET: 'test-google-secret',
                GITHUB_CLIENT_ID: 'test-github-id',
                GITHUB_CLIENT_SECRET: 'test-github-secret',
                // A test-only master key (ADR-041).
                KEY_ENCRYPTION_KEY: 'k1:Ae6s1Q0V9mHq3xT2bY7cW4nR8pK5jL0dF1gS6hU2vZw',
              },
            },
          })),
        ],
        test: { name: 'workerd', include: ['test/**/*.workerd.test.ts'] },
      },
    ],
  },
});
