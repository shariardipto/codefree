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
  const res = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: { ...process.env, NODE_NO_WARNINGS: '1', FORCE_COLOR: '0' },
  });
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  return { code: res.status ?? 1, tail: out.split('\n').slice(-40).join('\n') };
}
