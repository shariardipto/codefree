import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['gate-*/**/*.test.ts'],
    testTimeout: 600_000,
    fileParallelism: false,
  },
});
