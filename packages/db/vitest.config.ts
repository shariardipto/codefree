import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { WORKERD_COMPATIBILITY_DATE } from '../../vitest.neutral.js';

const migrations = fileURLToPath(new URL('./migrations/server', import.meta.url));
// CI uses Playwright's Chromium; locally CODEFREE_BROWSER_CHANNEL=msedge (or chrome) uses an installed browser.
const channel = process.env.CODEFREE_BROWSER_CHANNEL;

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: 'node', include: ['test/**/*.node.test.ts'] } },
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
        test: { name: 'workerd', include: ['test/**/*.workerd.test.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'chromium',
          include: ['test/**/*.browser.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(channel ? { launchOptions: { channel } } : {}),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});
