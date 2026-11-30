// SPDX-License-Identifier: Apache-2.0
// Packages the extension as a VSIX (doc/09-hosting.md, release.yml): builds dist/ (scripts/build.mjs), then packs it
// with vsce. Everything is bundled, so no dependencies go in. Usage: node scripts/package.mjs [--out <file.vsix>]
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVSIX } from '@vscode/vsce';

await import('./build.mjs');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../dist/package.json', import.meta.url), 'utf8'));
const at = process.argv.indexOf('--out');
const out =
  at >= 0 ? process.argv[at + 1] : fileURLToPath(new URL(`../codefree-${version}.vsix`, import.meta.url));
mkdirSync(dirname(out), { recursive: true });
await createVSIX({ cwd: dist, packagePath: out, dependencies: false });
console.log(`packaged ${out}`);
