// SPDX-License-Identifier: Apache-2.0
// Builds the extension into dist/ (doc/03-stack.md: esbuild): extension.cjs for the extension host, media/ for the
// panel, and package.json from manifest.json with this package's version. dist/ is the extension as VS Code loads it
// (F5 with --extensionDevelopmentPath=apps/vscode/dist) and as the release packages it (scripts/package.mjs).
// CODEFREE_VERSION sets the version: the release uses the CLI's, so the extension downloads the CLI from the same
// release. The listing's README (MARKETPLACE.md) and the license go in too.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
rmSync(at('dist'), { recursive: true, force: true });
mkdirSync(at('dist/media'), { recursive: true });

await build({
  entryPoints: [at('src/extension.ts')],
  outfile: at('dist/extension.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  minify: true,
  sourcemap: true,
  legalComments: 'linked',
  logLevel: 'warning',
});
await build({
  entryPoints: [at('media/panel.ts')],
  outfile: at('dist/media/panel.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  logLevel: 'warning',
});
for (const file of ['panel.css', 'icon.svg']) copyFileSync(at(`media/${file}`), at(`dist/media/${file}`));

copyFileSync(at('MARKETPLACE.md'), at('dist/README.md'));
copyFileSync(at('../../LICENSE'), at('dist/LICENSE'));

const version = process.env.CODEFREE_VERSION || JSON.parse(readFileSync(at('package.json'), 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a release version: ${version}`);
const manifest = JSON.parse(readFileSync(at('manifest.json'), 'utf8'));
writeFileSync(at('dist/package.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
console.log(`built dist/ (codefree ${version})`);
