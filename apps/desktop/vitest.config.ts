import { defineConfig } from 'vitest/config';

// app.test.ts builds the app (the web UI too) and starts Electron.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 240_000,
  },
});
