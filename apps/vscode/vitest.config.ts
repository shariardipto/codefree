import { defineConfig } from 'vitest/config';

// The extension's logic runs in Node without VS Code: only src/extension.ts imports the vscode module.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 30_000 } });
