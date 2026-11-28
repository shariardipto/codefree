// SPDX-License-Identifier: Apache-2.0
// Bundles the Node entry for the Docker image: dist/server.mjs plus the server migrations.
import { cpSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const out = new URL('../dist/', import.meta.url);
rmSync(out, { recursive: true, force: true });
await build({
  entryPoints: [new URL('../src/entry.node.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
  outfile: new URL('server.mjs', out).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['better-sqlite3'],
  // CommonJS dependencies inside an ESM bundle still call require().
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  legalComments: 'linked',
  logLevel: 'warning',
});
cpSync(new URL('../../../packages/db/migrations/server', import.meta.url), new URL('migrations', out), {
  recursive: true,
});
console.log('built dist/server.mjs');
