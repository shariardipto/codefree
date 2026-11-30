// SPDX-License-Identifier: Apache-2.0
// Packages the desktop app for this machine's system (doc/09-hosting.md, release.yml):
//   node scripts/package.mjs --version <v> --bin <dir> [--arch x64,arm64] [--catalog <dir>] --out <dir>
// --bin holds the CLI's release binaries (codefree-<os>-<arch>[.exe]); each architecture's goes in the app.
// --catalog holds a signed catalog.json and catalog.json.sig, shipped with the web UI as the web deploy ships them.
// Windows makes an NSIS installer, macOS a DMG per architecture, Linux an AppImage and a tarball.
// Signing Windows builds (release.yml, SignPath) takes two runs, so the app inside is signed before the installer:
//   --dir-only               the unpacked app only (win-unpacked), to sign its codefree.exe
//   --prepackaged <dir>      the installer from that signed folder; --bin, --arch and --catalog aren't used

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const version = option('version');
const bin = option('bin');
const out = option('out');
const prepackaged = option('prepackaged');
const dirOnly = args.includes('--dir-only');
if (!version || !/^\d+\.\d+\.\d+$/.test(version) || !out || (!bin && !prepackaged))
  throw new Error(
    'usage: package.mjs --version <x.y.z> (--bin <dir> [--arch x64,arm64] [--catalog <dir>] [--dir-only] | ' +
      '--prepackaged <dir>) --out <dir>',
  );

const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const builderOs = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform];
if (!os) throw new Error(`No desktop build for ${process.platform}.`);
const arches = (option('arch') ?? process.arch).split(',');
const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
const platform = { windows: Platform.WINDOWS, darwin: Platform.MAC, linux: Platform.LINUX }[os];
const config = {
  extends: at('electron-builder.yml'),
  extraMetadata: { version },
  directories: { output: out, buildResources: at('assets') },
};

if (prepackaged) {
  // The installer from an app folder that is already built (and signed): nothing in it changes.
  await build({
    prepackaged,
    targets: platform.createTarget(null, ...arches.map((a) => Arch[a])),
    config,
    projectDir: at(''),
    publish: 'never',
  });
  console.log(`packaged Codefree ${version} for ${os} from ${prepackaged} into ${out}`);
  process.exit(0);
}

// The web UI, main and preload, then the catalog the web deploy would ship.
execFileSync(process.execPath, [at('scripts/build.mjs')], { stdio: 'inherit' });
const catalog = option('catalog');
if (catalog) {
  mkdirSync(at('dist/web/catalog/v1'), { recursive: true });
  for (const file of ['catalog.json', 'catalog.json.sig'])
    copyFileSync(`${catalog}/${file}`, at(`dist/web/catalog/v1/${file}`));
}

// Each architecture's CLI, where electron-builder's extraResources takes it (cli-bin/${os}-${arch}).
rmSync(at('cli-bin'), { recursive: true, force: true });
for (const arch of arches) {
  const file = `codefree-${os}-${arch}${os === 'windows' ? '.exe' : ''}`;
  const from = `${bin}/${file}`;
  if (!existsSync(from)) throw new Error(`No CLI binary ${from}.`);
  const dir = at(`cli-bin/${builderOs}-${arch}`);
  mkdirSync(dir, { recursive: true });
  const to = `${dir}/codefree${os === 'windows' ? '.exe' : ''}`;
  copyFileSync(from, to);
  chmodSync(to, 0o755);
}

await build({
  targets: platform.createTarget(dirOnly ? 'dir' : null, ...arches.map((a) => Arch[a])),
  config,
  projectDir: at(''),
  publish: 'never',
});
console.log(
  `packaged Codefree ${version} for ${os} (${arches.join(', ')})${dirOnly ? ', unpacked only,' : ''} into ${out}`,
);
