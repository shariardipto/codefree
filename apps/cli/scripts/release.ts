// SPDX-License-Identifier: Apache-2.0
// The CLI release, on Bun (doc/09-hosting.md, release.yml).
//   build   [--all] --out <dir>                      compile the binaries (this machine's target, or every target)
//   package --version <v> --bin <dir> --out <dir>    checksums, npm packages, Homebrew, Scoop, winget, installers
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checksumFile,
  homebrewFormula,
  NPM_LAUNCHER,
  npmMainPackage,
  npmName,
  npmPlatformPackage,
  scoopManifest,
  wingetManifests,
} from '../release/artifacts.js';
import { hostTarget, TARGETS } from '../release/targets.js';

declare const Bun: {
  spawnSync(cmd: string[], options: { stdout: 'inherit'; stderr: 'inherit' }): { exitCode: number };
  CryptoHasher: new (alg: 'sha256') => { update(data: Uint8Array): void; digest(enc: 'hex'): string };
};

const cli = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
function need(name: string): string {
  const value = option(name);
  if (!value) {
    console.error(`release: --${name} is required`);
    process.exit(2);
  }
  return value;
}

function build(): void {
  const out = need('out');
  mkdirSync(out, { recursive: true });
  const host = hostTarget();
  const targets = args.includes('--all') ? TARGETS : host ? [host] : [];
  for (const t of targets) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        'build',
        join(cli, 'src/main.ts'),
        '--compile',
        '--minify',
        `--target=${t.bun}`,
        '--outfile',
        join(out, t.file),
      ],
      { stdout: 'inherit', stderr: 'inherit' },
    );
    if (result.exitCode !== 0) process.exit(result.exitCode);
  }
}

function sha256(file: string): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(readFileSync(file));
  return hasher.digest('hex');
}

function pack(): void {
  const version = need('version');
  const bin = need('bin');
  const out = need('out');
  const files = join(out, 'files');
  mkdirSync(files, { recursive: true });

  // The release assets: binaries and installers.
  for (const t of TARGETS) copyFileSync(join(bin, t.file), join(files, t.file));
  for (const script of ['install.sh', 'install.ps1'])
    copyFileSync(join(cli, 'install', script), join(files, script));
  const sums = Object.fromEntries(
    [...TARGETS.map((t) => t.file), 'install.sh', 'install.ps1'].map((f) => [f, sha256(join(files, f))]),
  );
  writeFileSync(join(files, 'SHA256SUMS'), checksumFile(sums));

  // npm: a package per target, then the launcher package.
  for (const t of TARGETS) {
    const dir = join(out, 'npm', npmName(t).replace('@codefree/', ''));
    mkdirSync(join(dir, 'bin'), { recursive: true });
    const binary = join(dir, 'bin', t.os === 'windows' ? 'codefree.exe' : 'codefree');
    copyFileSync(join(bin, t.file), binary);
    if (t.os !== 'windows') chmodSync(binary, 0o755);
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(npmPlatformPackage(version, t), null, 2)}\n`);
  }
  const main = join(out, 'npm', 'cli');
  mkdirSync(join(main, 'bin'), { recursive: true });
  writeFileSync(join(main, 'bin', 'codefree.js'), NPM_LAUNCHER, { mode: 0o755 });
  writeFileSync(join(main, 'package.json'), `${JSON.stringify(npmMainPackage(version), null, 2)}\n`);
  if (existsSync(join(cli, '..', '..', 'LICENSE'))) {
    for (const t of [...TARGETS.map((t) => npmName(t).replace('@codefree/', '')), 'cli'])
      copyFileSync(join(cli, '..', '..', 'LICENSE'), join(out, 'npm', t, 'LICENSE'));
  }

  // Package managers.
  mkdirSync(join(out, 'homebrew'), { recursive: true });
  writeFileSync(join(out, 'homebrew', 'codefree.rb'), homebrewFormula(version, sums));
  mkdirSync(join(out, 'scoop'), { recursive: true });
  writeFileSync(
    join(out, 'scoop', 'codefree.json'),
    `${JSON.stringify(scoopManifest(version, sums), null, 2)}\n`,
  );
  const winget = join(out, 'winget');
  mkdirSync(winget, { recursive: true });
  for (const [name, text] of Object.entries(wingetManifests(version, sums)))
    writeFileSync(join(winget, name), text);
  console.log(`release: packaged ${version} into ${out}`);
}

const command = args[0];
if (command === 'build') build();
else if (command === 'package') pack();
else {
  console.error(
    'usage: release.ts build [--all] --out <dir> | package --version <v> --bin <dir> --out <dir>',
  );
  process.exit(2);
}
