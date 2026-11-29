import { defineConfig } from 'vitest/config';

// The browser tests build the app and drive Chromium (Playwright); set CODEFREE_BROWSER_CHANNEL=msedge to use an
// installed Edge or Chrome instead of Playwright's Chromium.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
