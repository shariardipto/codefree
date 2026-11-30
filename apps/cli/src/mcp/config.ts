// SPDX-License-Identifier: Apache-2.0
// The user's MCP servers (ADR-027; doc/04-gateway.md, /mcp). REVIEW REQUIRED.
//   - A config is synced, so it holds no machine paths: `{home}` and `{env:NAME}` are filled in on each machine when
//     the server starts. Absolute paths are refused when a server is added.
//   - Approval is per device: it stores a fingerprint of the command, its arguments and its environment exactly as
//     synced. A config that changes anywhere needs approving again before it runs on this device. (The environment
//     is included because it can change what runs, e.g. NODE_OPTIONS.)
import type { McpServerData } from '@codefree/sync';

export const SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** Codefree's own tools use this prefix. */
export const RESERVED_NAMES = new Set(['codefree']);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER = /\{(home|env:([A-Za-z_][A-Za-z0-9_]*))\}/g;

/** Looks like a path on one machine: absolute, a drive, a share, or the home shortcut, alone or after `=`. */
function machinePath(value: string): boolean {
  return /(^|=)(\/|~|[A-Za-z]:[\\/]|\\\\)/.test(value);
}

/** Why a config can't be synced, or undefined if it can. */
export function checkServer(data: McpServerData): string | undefined {
  if (!SERVER_NAME.test(data.name))
    return 'A server name is 1 to 32 lowercase letters, digits and dashes, starting with a letter or digit.';
  if (RESERVED_NAMES.has(data.name)) return `${data.name} is reserved for Codefree's own tools.`;
  if (!data.command.trim()) return 'Give the command that starts the server.';
  if (/[\\/]/.test(data.command.replace(PLACEHOLDER, '')) || machinePath(data.command))
    return `Use a command on PATH (like npx, uvx or docker), not a path: ${data.command}`;
  for (const value of [...data.args, ...Object.values(data.env ?? {})])
    if (machinePath(value))
      return `${value} is a path on this machine, and configs sync to your other machines. Write it with {home} or {env:NAME} instead.`;
  for (const name of Object.keys(data.env ?? {}))
    if (!ENV_NAME.test(name)) return `${name} isn't a valid environment variable name.`;
  return undefined;
}

/** The value with this machine's `{home}` and `{env:NAME}` filled in. */
export function expand(
  value: string,
  machine: { home: string; env: Readonly<Record<string, string | undefined>> },
) {
  return value.replace(PLACEHOLDER, (_, what: string, name?: string) => {
    if (what === 'home') return machine.home;
    const set = name ? machine.env[name] : undefined;
    if (set === undefined)
      throw new Error(`Set ${name} on this machine: the server's config uses {env:${name}}.`);
    return set;
  });
}

/** What approval covers: the command, the arguments and the environment, exactly as synced. */
export async function fingerprint(data: McpServerData): Promise<string> {
  const env = Object.entries(data.env ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const text = JSON.stringify([data.command, data.args, env]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

const quote = (word: string) => (/^[\w@%+=:,./{}-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

/** The command line as a person reads it before approving. */
export function commandLine(data: McpServerData): string {
  const env = Object.entries(data.env ?? {}).map(([k, v]) => `${k}=${quote(v)}`);
  return [...env, data.command, ...data.args].map((w, i) => (i < env.length ? w : quote(w))).join(' ');
}
