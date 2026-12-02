// SPDX-License-Identifier: Apache-2.0
// The extension's agent runs in the CLI (doc/07-clients.md, VS Code: the shared engine through `codefree serve
// --stdio`). This finds the CLI (the setting, then PATH, then a copy downloaded earlier), downloads it on first run
// from the release with its SHA256SUMS checksum checked, and starts `serve --stdio` with an RpcEngine on its pipes.
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { RpcEngine, readLines } from '@codefree/agent/rpc';
import { downloadUrl, TARGETS, type Target } from '@codefree/cli/release';

/** Is this Linux musl-based (Alpine)? Node reports a glibc version only on glibc. */
function isMusl(): boolean {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return !report?.header?.glibcVersionRuntime;
}

/** The release asset for this machine. */
export function cliTarget(
  platform: string = process.platform,
  arch: string = process.arch,
  musl: boolean = platform === 'linux' && isMusl(),
): Target | undefined {
  const os =
    platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : '';
  return TARGETS.find((t) => t.os === os && t.arch === arch && Boolean(t.libc) === (os === 'linux' && musl));
}

const exists = async (path: string) => {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
};

export class CliError extends Error {
  override readonly name = 'CliError';
}

/** Where a downloaded CLI of `version` lives, under the extension's storage folder. */
export const downloadedCli = (storage: string, version: string, platform: string = process.platform) =>
  join(storage, 'bin', version, platform === 'win32' ? 'codefree.exe' : 'codefree');

/** The CLI to run: `configured` (the codefree.cliPath setting), else `codefree` on PATH, else `downloaded`. */
export async function findCli(options: {
  configured?: string;
  env: Readonly<Record<string, string | undefined>>;
  platform?: string;
  downloaded?: string;
}): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  if (options.configured?.trim()) {
    const path = options.configured.trim();
    if (await exists(path)) return path;
    throw new CliError(`The codefree.cliPath setting points to ${path}, which isn't there.`);
  }
  const path = options.env.PATH ?? options.env.Path ?? '';
  // On Windows an npm install puts a .cmd shim on PATH; the release puts the .exe.
  const names = platform === 'win32' ? ['codefree.exe', 'codefree.cmd'] : ['codefree'];
  for (const dir of path.split(platform === 'win32' ? ';' : ':').filter(Boolean))
    for (const name of names) if (await exists(join(dir, name))) return join(dir, name);
  if (options.downloaded && (await exists(options.downloaded))) return options.downloaded;
  return undefined;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Downloads the CLI of `version` for `target` to `path`, checked against the release's SHA256SUMS. */
export async function downloadCli(options: {
  version: string;
  target: Target;
  path: string;
  fetch?: typeof fetch;
}): Promise<string> {
  const fetchFn = options.fetch ?? fetch;
  const get = async (file: string) => {
    const res = await fetchFn(downloadUrl(options.version, file));
    if (!res.ok)
      throw new CliError(`Could not download ${file} for Codefree ${options.version} (HTTP ${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const sums = new TextDecoder().decode(await get('SHA256SUMS'));
  const expected = sums
    .split('\n')
    .map((line) => /^([0-9a-f]{64}) [ *](.+)$/i.exec(line.trim()))
    .find((m) => m?.[2] === options.target.file)?.[1]
    ?.toLowerCase();
  if (!expected) throw new CliError(`The release has no checksum for ${options.target.file}.`);
  const binary = await get(options.target.file);
  if (sha256(binary) !== expected)
    throw new CliError(`${options.target.file} doesn't match its checksum, so it wasn't installed.`);
  await mkdir(dirname(options.path), { recursive: true });
  const partial = `${options.path}.partial`;
  try {
    await writeFile(partial, binary, { mode: 0o755 });
    await chmod(partial, 0o755);
    await rename(partial, options.path);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  await access(options.path);
  return options.path;
}

export interface Serve {
  engine: RpcEngine;
  child: ChildProcess;
  /** The end of what the CLI wrote to stderr: why it stopped, if it did. */
  stderr(): string;
  /** Settles with the exit code when the CLI exits. */
  exited: Promise<number | null>;
  stop(): Promise<void>;
}

/** Starts `<cli> [...args] serve --stdio` and connects an RpcEngine to it. */
export function startServe(
  cli: string,
  options: { args?: string[]; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Serve {
  const child = spawn(cli, [...(options.args ?? []), 'serve', '--stdio'], {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    // A .cmd shim can only run through the shell; the arguments are fixed words.
    shell: /\.(cmd|bat)$/i.test(cli),
  });
  let errors = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    errors = (errors + chunk.toString('utf8')).slice(-4000);
  });
  const exited = new Promise<number | null>((resolve) => {
    child.on('error', (error) => {
      errors += String(error);
      resolve(null);
    });
    child.on('exit', (code) => resolve(code));
  });
  const engine = new RpcEngine({
    send: (message) => {
      child.stdin?.write(`${message}\n`);
    },
    messages: readLines(child.stdout as AsyncIterable<Uint8Array>),
  });
  return {
    engine,
    child,
    stderr: () => errors,
    exited,
    async stop() {
      child.stdin?.end();
      // A clean exit saves the engine's state; one that hangs is killed after 15 s.
      const timer = setTimeout(() => child.kill(), 15_000);
      await exited;
      clearTimeout(timer);
    },
  };
}
