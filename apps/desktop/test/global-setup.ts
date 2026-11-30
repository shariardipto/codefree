// SPDX-License-Identifier: Apache-2.0
// Builds the app once (main, preload and the web UI) before the tests that start Electron.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function setup(): void {
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/build.mjs', import.meta.url))], {
    stdio: 'inherit',
  });
}
