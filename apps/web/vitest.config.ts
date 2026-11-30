import { defineConfig } from 'vitest/config';

// The browser tests build the app and drive Chromium (Playwright); set CODEFREE_BROWSER_CHANNEL=msedge to use an
// installed Edge or Chrome instead of Playwright's Chromium.
export default defineConfig({
  // What the production build defines: no test catalog key, so src/lib/catalog.ts trusts the built-in keys.
  define: { __CODEFREE_TEST_CATALOG_KEY__: JSON.stringify('') },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
