// SPDX-License-Identifier: Apache-2.0
// The VSIX a release builds (doc/09-hosting.md, release.yml): the extension `codefree.codefree` at the release's
// version (so it downloads the CLI from the same release), the bundle and the panel's files, the listing's README and
// the license, and nothing else (no source maps, no dependencies).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { afterAll, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'codefree-vsix-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Every file in a zip, from its central directory (local headers may leave sizes to a trailing descriptor). */
function unzip(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const skip = nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    at += 46 + skip;
  }
  return files;
}

it('packages the extension at the release version, with only what it needs', () => {
  const out = join(dir, 'codefree.vsix');
  const run = spawnSync(process.execPath, ['scripts/package.mjs', '--out', out], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, CODEFREE_VERSION: '1.2.3' },
    encoding: 'utf8',
  });
  expect(run.status, run.stderr).toBe(0);
  const files = unzip(readFileSync(out));
  expect([...files.keys()].sort()).toEqual([
    '[Content_Types].xml',
    'extension.vsixmanifest',
    'extension/LICENSE.txt',
    'extension/extension.cjs',
    'extension/media/icon.svg',
    'extension/media/panel.css',
    'extension/media/panel.js',
    'extension/package.json',
    'extension/readme.md',
  ]);
  const manifest = JSON.parse(files.get('extension/package.json')?.toString('utf8') ?? '{}');
  expect(manifest).toMatchObject({
    name: 'codefree',
    publisher: 'codefree',
    version: '1.2.3',
    main: './extension.cjs',
    engines: { vscode: '^1.100.0' },
  });
  expect(manifest.dependencies).toBeUndefined();
  expect(files.get('extension.vsixmanifest')?.toString('utf8')).toContain(
    'Id="codefree" Version="1.2.3" Publisher="codefree"',
  );
  expect(files.get('extension/readme.md')?.toString('utf8')).toMatch(/^# Codefree\n/);
  // The bundle carries no require() of anything but vscode and Node's own modules.
  const bundle = files.get('extension/extension.cjs')?.toString('utf8') ?? '';
  const required = new Set([...bundle.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]));
  for (const name of required) expect(name, name).toMatch(/^(vscode|node:.+|[a-z_]+)$/);
  expect(required.has('vscode')).toBe(true);
}, 180_000);
