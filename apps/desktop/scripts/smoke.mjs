// SPDX-License-Identifier: Apache-2.0
// Starts the packaged app in its smoke-test mode and checks the answer (doc/09-hosting.md, release.yml; Gate D3):
//   node scripts/smoke.mjs --dir <electron-builder output> [--version <x.y.z>]
// The app starts hidden with a profile of its own, renders the UI, runs its bundled CLI (with an empty home, so
// nothing reaches the server), writes what it found, and exits. Its Electron fuses are read from the binary too.
// On Linux it needs a display: run this under xvfb-run.
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const { FuseV1Options, getCurrentFuseWire } = createRequire(import.meta.url)('@electron/fuses');
/** electron-builder.yml's fuses, as the binary must have them ('0' off, '1' on). */
const FUSES = {
  RunAsNode: '0',
  EnableCookieEncryption: '1',
  EnableNodeOptionsEnvironmentVariable: '0',
  EnableNodeCliInspectArguments: '0',
  EnableEmbeddedAsarIntegrityValidation: '1',
  OnlyLoadAppFromAsar: '1',
  GrantFileProtocolExtraPrivileges: '0',
};

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const dir = option('dir');
if (!dir) throw new Error('usage: smoke.mjs --dir <electron-builder output> [--version <x.y.z>]');

/** The unpacked app's executable, where electron-builder leaves it for this system. */
function executable() {
  if (process.platform === 'win32') return join(dir, 'win-unpacked', 'codefree.exe');
  if (process.platform === 'linux') return join(dir, 'linux-unpacked', 'codefree');
  // macOS: this machine's architecture first (mac-arm64 on Apple silicon, mac on Intel).
  const own = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
  const folders = readdirSync(dir).filter((f) => f.startsWith('mac'));
  for (const folder of [own, ...folders.filter((f) => f !== own)].filter((f) => folders.includes(f))) {
    const app = readdirSync(join(dir, folder)).find((f) => f.endsWith('.app'));
    if (!app) continue;
    const macos = join(dir, folder, app, 'Contents', 'MacOS');
    const [name] = readdirSync(macos);
    if (name) return join(macos, name);
  }
  throw new Error(`No packaged app in ${dir}.`);
}

const exe = executable();
if (!existsSync(exe)) throw new Error(`No packaged app at ${exe}.`);

// macOS keeps the fuses in the framework: the reader takes the .app.
const wire = await getCurrentFuseWire(process.platform === 'darwin' ? dirname(dirname(dirname(exe))) : exe);
const fuses = Object.fromEntries(
  Object.keys(FUSES).map((name) => [name, String.fromCharCode(wire[FuseV1Options[name]])]),
);
const wrongFuses = Object.keys(FUSES).filter((name) => fuses[name] !== FUSES[name]);

const work = mkdtempSync(join(tmpdir(), 'codefree-smoke-'));
const out = join(work, 'result.json');
// The development settings point at a CLI that doesn't exist and a profile of their own: the installed app must
// ignore both (security.ts), or the CLI check fails and the profile appears.
const otherProfile = join(work, 'other-profile');
const env = {
  ...process.env,
  CI: 'true',
  CODEFREE_HOME: join(work, 'home'),
  CODEFREE_DESKTOP_CLI: JSON.stringify(['codefree-not-installed']),
  CODEFREE_DESKTOP_USER_DATA: otherProfile,
};
delete env.ELECTRON_RUN_AS_NODE;
const exit = await new Promise((done) => {
  execFile(exe, [`--smoke-test=${out}`], { env, timeout: 120_000 }, (error, stdout, stderr) => {
    if (stdout.trim()) console.log(stdout.trim());
    if (stderr.trim()) console.error(stderr.trim());
    done(error ? (error.code ?? 1) : 0);
  });
});
const result = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
const usedOtherProfile = existsSync(otherProfile);
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify({ exe, exit, result, fuses }));
const version = option('version');
if (wrongFuses.length)
  console.error(`Fuses not as electron-builder.yml sets them: ${wrongFuses.join(', ')}.`);
if (usedOtherProfile) console.error('The installed app used CODEFREE_DESKTOP_USER_DATA.');
if (
  exit !== 0 ||
  !result?.ok ||
  wrongFuses.length > 0 ||
  usedOtherProfile ||
  (version && (result.app !== version || result.cli !== version))
) {
  console.error('The packaged app failed its smoke test.');
  process.exit(1);
}
console.log(
  `The packaged app started and answered: ${result.heading} (app ${result.app}, CLI ${result.cli}).`,
);
