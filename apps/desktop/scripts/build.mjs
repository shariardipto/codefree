// SPDX-License-Identifier: Apache-2.0
// Builds the desktop app into dist/ (doc/03-stack.md: esbuild, Vite): main.cjs for the main process, preload.cjs for
// the sandboxed preload, and web/ with the web UI (apps/web), whose _headers carry the CSP the app serves.
// `--no-web` skips the web UI (it doesn't change between main-process edits). CODEFREE_CATALOG works as for the web
// build: the catalog whose browser-enabled providers the CSP's connect-src allows.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { build as vite } from 'vite';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const withWeb = !process.argv.includes('--no-web');
for (const file of ['main.cjs', 'main.cjs.map', 'preload.cjs']) rmSync(at(`dist/${file}`), { force: true });
mkdirSync(at('dist'), { recursive: true });

const common = {
  bundle: true,
  format: 'cjs',
  external: ['electron'],
  logLevel: 'warning',
  legalComments: 'none',
};
await esbuild({
  ...common,
  entryPoints: [at('src/main.ts')],
  outfile: at('dist/main.cjs'),
  platform: 'node',
  target: 'node22',
  sourcemap: true,
});
await esbuild({
  ...common,
  entryPoints: [at('src/preload.ts')],
  outfile: at('dist/preload.cjs'),
  platform: 'browser',
  target: 'chrome140',
});

cpSync(at('assets'), at('dist/assets'), { recursive: true });

if (withWeb) {
  const webRoot = at('../web');
  await vite({
    root: webRoot,
    configFile: `${webRoot}/vite.config.ts`,
    configLoader: 'runner',
    logLevel: 'warn',
    build: { outDir: at('dist/web'), emptyOutDir: true },
  });
}
console.log(`built dist/${withWeb ? ' (with the web UI)' : ''}`);
