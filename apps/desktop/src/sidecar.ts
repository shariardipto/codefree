// SPDX-License-Identifier: Apache-2.0
// The CLI as the desktop app's sidecar (doc/07-clients.md, desktop): the app ships the codefree binary and runs it
// for what needs this machine (the gateway, the session, the keys). It runs without a shell, never prompts (CI=true),
// and is killed if it hangs.
import { execFile } from 'node:child_process';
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
}
