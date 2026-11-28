import { defineConfig } from 'vitest/config';

// The CLI runs on Bun in production; tests run on Node with injected services (all three OSes in CI).
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 30_000 } });
