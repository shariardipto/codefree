// SPDX-License-Identifier: Apache-2.0
// Runs a workspace command for a gate check and returns its exit code plus the output tail.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export interface CheckResult {
  code: number;
  tail: string;
}

export function runCheck(command: string, args: string[]): CheckResult {
  // Under `pnpm gate:…`, run the same pnpm that started the gate (a global pnpm may be missing or another version).
  const pnpm =
    command === 'pnpm' && process.env.npm_execpath?.includes('pnpm') ? process.env.npm_execpath : undefined;
  const viaNode = pnpm !== undefined && /\.[cm]?js$/.test(pnpm); // pnpm can be a script or a native binary
  const [file, argv] = pnpm
    ? viaNode
      ? [process.execPath, [pnpm, ...args]]
      : [pnpm, args]
    : [command, args];
  const res = spawnSync(file, argv, {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: !pnpm && process.platform === 'win32',
    env: { ...process.env, NODE_NO_WARNINGS: '1', FORCE_COLOR: '0' },
  });
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  return { code: res.status ?? 1, tail: out.split('\n').slice(-40).join('\n') };
}
