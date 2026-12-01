// SPDX-License-Identifier: Apache-2.0
// The release (doc/09-hosting.md, release.yml): the package-manager files, the embedded migrations, and this
// machine's compiled binary, installed by the real install script from a local copy of a release.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  checksumFile,
  homebrewFormula,
  npmMainPackage,
  npmName,
  npmPlatformPackage,
  scoopManifest,
  WINGET_ID,
  wingetManifests,
} from '../release/artifacts.js';
import { hostTarget, TARGETS } from '../release/targets.js';
import { embedMigrations } from '../scripts/embed-migrations.mjs';

const cli = fileURLToPath(new URL('..', import.meta.url));
const VERSION = (JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')) as { version: string }).version;
const sums = Object.fromEntries(TARGETS.map((t, i) => [t.file, String(i).repeat(64).slice(0, 64)]));

describe('release files', () => {
  it('names one binary per target, glibc and musl for Linux', () => {
    expect(TARGETS.map((t) => t.file)).toEqual([
      'codefree-linux-x64',
      'codefree-linux-arm64',
      'codefree-linux-x64-musl',
      'codefree-linux-arm64-musl',
      'codefree-darwin-x64',
      'codefree-darwin-arm64',
      'codefree-windows-x64.exe',
      'codefree-windows-arm64.exe',
    ]);
  });

  it('writes checksums sha256sum can check', () => {
    expect(checksumFile({ b: 'bb', a: 'aa' })).toBe('aa  a\nbb  b\n');
  });

  it('makes npm packages: one per target, and a launcher that depends on them all', () => {
    const musl = TARGETS.find((t) => t.libc === 'musl' && t.arch === 'arm64');
    expect(musl && npmPlatformPackage('1.2.3', musl)).toMatchObject({
      name: '@codefree/cli-linux-arm64-musl',
      os: ['linux'],
      cpu: ['arm64'],
      libc: ['musl'],
    });
    const win = TARGETS.find((t) => t.os === 'windows' && t.arch === 'x64');
    expect(win && npmPlatformPackage('1.2.3', win)).not.toHaveProperty('libc');
    const main = npmMainPackage('1.2.3');
    expect(main.bin).toEqual({ codefree: 'bin/codefree.js' });
    expect(Object.keys(main.optionalDependencies)).toEqual(TARGETS.map(npmName));
    expect(Object.values(main.optionalDependencies).every((v) => v === '1.2.3')).toBe(true);
    expect(main).not.toHaveProperty('scripts'); // no install scripts
  });

  it('makes the Homebrew formula, Scoop manifest and winget manifests from the checksums', () => {
    const formula = homebrewFormula('1.2.3', sums);
    for (const t of TARGETS.filter((t) => t.os !== 'windows' && !t.libc)) {
      expect(formula).toContain(
        `url "https://github.com/shariardipto/codefree/releases/download/v1.2.3/${t.file}"`,
      );
      expect(formula).toContain(`sha256 "${sums[t.file]}"`);
    }
    const scoop = scoopManifest('1.2.3', sums);
    expect(scoop.architecture['64bit']).toEqual({
      url: 'https://github.com/shariardipto/codefree/releases/download/v1.2.3/codefree-windows-x64.exe#/codefree.exe',
      hash: sums['codefree-windows-x64.exe'],
    });
    const winget = wingetManifests('1.2.3', sums);
    expect(Object.keys(winget)).toEqual([
      `${WINGET_ID}.yaml`,
      `${WINGET_ID}.installer.yaml`,
      `${WINGET_ID}.locale.en-US.yaml`,
    ]);
    const installer = parse(winget[`${WINGET_ID}.installer.yaml`] as string) as {
      Installers: Array<Record<string, string>>;
    };
    expect(installer.Installers.map((i) => i.Architecture)).toEqual(['x64', 'arm64']);
    expect(installer.Installers[0]?.InstallerSha256).toBe(sums['codefree-windows-x64.exe']?.toUpperCase());
    expect(() => homebrewFormula('1.2.3', {})).toThrow('no checksum');
  });

  it('embeds the current client migrations (run `node scripts/embed-migrations.mjs`)', () => {
    expect(readFileSync(join(cli, 'src/generated/migrations.ts'), 'utf8')).toBe(embedMigrations());
  });
});

describe("this machine's binary", () => {
  const target = hostTarget();
  const work = mkdtempSync(join(tmpdir(), 'codefree-release-'));
  const binary = join(work, target?.file ?? 'codefree');
  let server: Server;
  let base = '';
  const served = join(work, 'release');

  beforeAll(async () => {
    if (!target) return;
    execFileSync(
      'npx',
      ['-y', 'bun@1.4.5', 'build', join(cli, 'src/main.ts'), '--compile', '--outfile', binary],
      {
        stdio: 'ignore',
        shell: process.platform === 'win32',
      },
    );
    // A local copy of a release: this binary under its asset name, and its checksum.
    execFileSync(
      process.platform === 'win32' ? 'cmd' : 'mkdir',
      process.platform === 'win32' ? ['/c', 'mkdir', served] : ['-p', served],
    );
    copyFileSync(binary, join(served, target.file));
    const sum = createHash('sha256').update(readFileSync(binary)).digest('hex');
    writeFileSync(join(served, 'SHA256SUMS'), checksumFile({ [target.file]: sum }));
    server = createServer((req, res) => {
      try {
        res.end(readFileSync(join(served, (req.url ?? '/').slice(1))));
      } catch {
        res.statusCode = 404;
        res.end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 300_000);

  afterAll(() => {
    server?.close();
    rmSync(work, { recursive: true, force: true });
  });

  it('runs compiled, migrating its database from the embedded migrations', () => {
    if (!target) return;
    const home = join(work, 'home');
    const env = { ...process.env, CODEFREE_HOME: home, CODEFREE_SERVER: 'http://127.0.0.1:9', CI: 'true' };
    expect(execFileSync(binary, ['version'], { env, encoding: 'utf8' }).trim()).toBe(VERSION);
    // Signed out, a command stops and asks to sign in (ADR-049); the database is created and migrated all the same.
    let refused = '';
    try {
      execFileSync(binary, ['providers', 'list', '--json'], { env, encoding: 'utf8' });
    } catch (error) {
      refused = String((error as { stdout?: string }).stdout ?? '');
    }
    expect(JSON.parse(refused)).toMatchObject({ error: { code: 'auth_required' } });
  });

  const installer = process.platform === 'win32' ? 'install.ps1' : 'install.sh';
  /** Runs the installer without blocking: the release is served from this same process. */
  const install = (dir: string) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const [command, argv, extra] =
        process.platform === 'win32'
          ? ([
              'powershell',
              ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(cli, 'install', installer)],
              { CODEFREE_NO_PATH: '1' },
            ] as const)
          : (['sh', [join(cli, 'install', installer)], { HOME: work }] as const);
      const child = spawn(command, [...argv], {
        env: { ...process.env, CODEFREE_RELEASES_URL: base, CODEFREE_INSTALL_DIR: dir, ...extra },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => {
        stdout += String(d);
      });
      child.stderr.on('data', (d) => {
        stderr += String(d);
      });
      const timer = setTimeout(() => child.kill(), 120_000);
      child.on('close', (status) => {
        clearTimeout(timer);
        resolve({ status, stdout, stderr });
      });
    });

  it(`installs from a release with ${installer}, after checking the checksum`, async () => {
    if (!target) return;
    const dir = join(work, 'bin');
    const result = await install(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Installed codefree ${VERSION}`);
    const installed = join(dir, process.platform === 'win32' ? 'codefree.exe' : 'codefree');
    expect(execFileSync(installed, ['version'], { encoding: 'utf8' }).trim()).toBe(VERSION);
  });

  it('installs nothing when the checksum is wrong', async () => {
    if (!target) return;
    writeFileSync(join(served, 'SHA256SUMS'), checksumFile({ [target.file]: '0'.repeat(64) }));
    const dir = join(work, 'bad');
    const result = await install(dir);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("doesn't match");
    expect(() =>
      readFileSync(join(dir, process.platform === 'win32' ? 'codefree.exe' : 'codefree')),
    ).toThrow();
  });
});
