// SPDX-License-Identifier: Apache-2.0
// Argument parsing: positionals plus --flag, --flag=value and --flag value. Repeatable flags collect values.
import { usageError } from './errors.js';

export interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string[]>;
}

/** Flags that never take a value. */
const BOOLEAN_FLAGS = new Set([
  'json',
  'help',
  'force',
  'no-unlock',
  'merge',
  'refresh',
  'no-test',
  'key-stdin',
  'recovery-key',
  'dry-run',
  'background',
  'local',
  'yes',
  'off',
  'autostart',
  'allow-edits',
  'stdio',
  'undo',
  'status',
  'ok',
  'errors',
]);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const add = (name: string, value: string) => flags.set(name, [...(flags.get(name) ?? []), value]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--') || arg === '--') {
      positionals.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) {
      add(body.slice(0, eq), body.slice(eq + 1));
    } else if (BOOLEAN_FLAGS.has(body)) {
      add(body, 'true');
    } else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw usageError(`--${body} needs a value.`);
      add(body, value);
      i++;
    }
  }
  return { positionals, flags };
}

export const flag = (args: ParsedArgs, name: string): string | undefined => args.flags.get(name)?.at(-1);
export const flagAll = (args: ParsedArgs, name: string): string[] => args.flags.get(name) ?? [];
export const has = (args: ParsedArgs, name: string): boolean => args.flags.get(name)?.at(-1) === 'true';
