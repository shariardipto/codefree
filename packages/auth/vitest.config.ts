import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { WORKERD_COMPATIBILITY_DATE } from '../../vitest.neutral.js';

const migrations = fileURLToPath(new URL('../db/migrations/server', import.meta.url));

// Pure tests (*.test.ts) run in both runtimes; the database suite runs on SQLite (node) and D1 (workerd).
export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'node', include: ['test/**/*.test.ts'], exclude: ['test/**/*.workerd.test.ts'] },
      },
      {
        extends: true,
        plugins: [
          cloudflareTest(async () => ({
            miniflare: {
              compatibilityDate: WORKERD_COMPATIBILITY_DATE,
              d1Databases: ['DB'],
              bindings: { TEST_MIGRATIONS: await readD1Migrations(migrations) },
            },
          })),
        ],
        test: { name: 'workerd', include: ['test/**/*.test.ts'], exclude: ['test/**/*.node.test.ts'] },
      },
    ],
  },
});
