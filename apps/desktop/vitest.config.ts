import { defineConfig } from 'vitest/config';

// The app is built once (test/global-setup.ts). Test files that start Electron run one at a time.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
});
