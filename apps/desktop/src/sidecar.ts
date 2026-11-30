// SPDX-License-Identifier: Apache-2.0
// The CLI as the desktop app's sidecar (doc/07-clients.md, desktop): the app ships the codefree binary and runs it
// for what needs this machine (the gateway, the session, the keys). It runs without a shell, never prompts (CI=true),
// and is killed if it hangs.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface Cli {
  command: string;
  /** Arguments before the command's own, e.g. a script for a runtime. */
  args: readonly string[];
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Which CLI to run: CODEFREE_DESKTOP_CLI (a JSON array, `[command, ...args]`, for development and tests), else the
 * binary the app ships in resources/bin, else `codefree` on PATH.
 */
export function findCli(
  env: Readonly<Record<string, string | undefined>>,
  resourcesPath: string | undefined,
  platform: string,
): Cli {
  const override = env.CODEFREE_DESKTOP_CLI;
  if (override) {
    const parsed: unknown = JSON.parse(override);
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((p) => typeof p === 'string' && p))
      throw new Error('CODEFREE_DESKTOP_CLI must be a JSON array of strings: [command, ...args].');
    return { command: parsed[0] as string, args: parsed.slice(1) as string[] };
  }
  const name = platform === 'win32' ? 'codefree.exe' : 'codefree';
  if (resourcesPath) {
    const bundled = join(resourcesPath, 'bin', name);
    if (existsSync(bundled)) return { command: bundled, args: [] };
  }
  return { command: name, args: [] };
}

export function runCli(
  cli: Cli,
  args: readonly string[],
  options: { env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<CliResult> {
  return new Promise((done) => {
    execFile(
      cli.command,
      [...cli.args, ...args],
      {
        env: { ...process.env, ...options.env, CI: 'true' },
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        shell: false,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        done({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/** The CLI's version, or null when it can't be run. */
export async function cliVersion(cli: Cli): Promise<string | null> {
  const result = await runCli(cli, ['version'], { timeoutMs: 15_000 });
  const version = result.stdout.trim();
  return result.code === 0 && version ? version : null;
}

/** What the window's status call answers. */
export interface DesktopStatus {
  app: string;
  cli: { version: string } | { error: string };
  /** The CLI holds a session (checked on this computer). */
  signedIn: boolean;
  /** The local gateway, checked on this computer. */
  gateway: { running: boolean; port: number };
}

export type SignInStart = { url: string; code: string } | { signedIn: true } | { error: string };

/** What `codefree login` prints while it waits for the browser. */
const CODE_LINE = /open (\S+)\s+and confirm the code (\S+?)\.(?:\s|$)/;

/**
 * Starts `codefree login`. Answers with the address and code as soon as the CLI prints them, and leaves it waiting
 * for the user to approve in the browser (it stores the session itself). One sign-in runs at a time.
 */
export function startSignIn(cli: Cli): Promise<SignInStart> {
  return new Promise((done) => {
    const child = spawn(cli.command, [...cli.args, 'login', '--json'], {
      env: { ...process.env, CI: 'true' },
      windowsHide: true,
      shell: false,
    });
    let stderr = '';
    let answered = false;
    const answer = (value: SignInStart) => {
      if (answered) return;
      answered = true;
      done(value);
    };
    child.stdout.resume();
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      const match = CODE_LINE.exec(stderr);
      if (match) answer({ url: match[1] as string, code: match[2] as string });
    });
    child.on('error', () => answer({ error: 'The codefree CLI was not found or did not start.' }));
    child.on('exit', (code) => {
      if (code === 0) answer({ signedIn: true });
      const last = stderr.trim().split(/\r?\n/).at(-1);
      answer({ error: last || 'Sign-in did not finish. Run `codefree login` in a terminal.' });
    });
  });
}
