// SPDX-License-Identifier: Apache-2.0
// The agent's tools over a Workspace, the permission gate in front of them, and the undo journal behind them
// (doc/10-security.md: agent damage). REVIEW REQUIRED. Every engine uses these, so the rules are the same
// everywhere: the reference engine here, the real engine (P2-04), and every client.
import { commandRisk, isSecretFile, PathError, workspacePath } from './safety.js';
import type { AgentMode, CommandRisk, ToolName } from './types.js';
import type { Workspace } from './workspace.js';

/** What the model is told about each tool (JSON Schema parameters, OpenAI style). */
export const TOOL_DEFINITIONS: ReadonlyArray<{
  name: ToolName;
  description: string;
  parameters: Record<string, unknown>;
}> = [
  {
    name: 'read_file',
    description: 'Read a text file in the workspace.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'list_files',
    description: 'List the files in the workspace.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'search',
    description: 'Find lines containing a text in the workspace files.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'edit_file',
    description: 'Replace old_text with new_text in a file. old_text must appear exactly once.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file with the given content.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command in the workspace root, such as the tests.',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  },
];

export const READ_LIMIT = 100_000;
export const OUTPUT_LIMIT = 20_000;
export const COMMAND_TIMEOUT_MS = 120_000;

const EDITS = new Set<ToolName>(['edit_file', 'write_file']);
const text = (input: Record<string, unknown>, key: string) =>
  typeof input[key] === 'string' ? (input[key] as string) : '';

// ---------------------------------------------------------------------------------------------------------------
// The permission gate.

export interface Allowances {
  /** allow_session was given for an edit. */
  edits: boolean;
  /** allow_session was given for a safe command. */
  safeCommands: boolean;
}

export type Gate =
  | { action: 'run' }
  | { action: 'refuse'; message: string }
  | { action: 'ask'; kind: 'edit' | 'command'; risk?: CommandRisk };

export function gate(
  mode: AgentMode,
  allowed: Allowances,
  name: ToolName,
  input: Record<string, unknown>,
): Gate {
  if (EDITS.has(name)) {
    if (mode === 'plan')
      return { action: 'refuse', message: 'Plan mode: no edits. Describe the change instead.' };
    // A secret file asks every time, whatever the mode or earlier answers.
    let secret = false;
    try {
      secret = isSecretFile(workspacePath(text(input, 'path')));
    } catch {
      return { action: 'run' }; // the tool reports the bad path
    }
    if (!secret && (mode === 'auto' || allowed.edits)) return { action: 'run' };
    return { action: 'ask', kind: 'edit' };
  }
  if (name === 'run_command') {
    if (mode === 'plan')
      return { action: 'refuse', message: 'Plan mode: no commands. Describe what you would run.' };
    const command = text(input, 'command');
    const risk = commandRisk(command);
    if (risk === 'never') return { action: 'refuse', message: `Refused: \`${command}\` is never run.` };
    if (risk === 'safe' && (mode === 'auto' || allowed.safeCommands)) return { action: 'run' };
    return { action: 'ask', kind: 'command', risk };
  }
  return { action: 'run' };
}

// ---------------------------------------------------------------------------------------------------------------
// A line diff for permission requests and review.

export function unifiedDiff(path: string, before: string | undefined, after: string): string {
  const a = before === undefined || before === '' ? [] : before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (lcs[i] as number[])[j] =
        a[i] === b[j]
          ? ((lcs[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((lcs[i + 1] as number[])[j] as number, (lcs[i] as number[])[j + 1] as number);
  const lines = [`--- ${before === undefined ? '/dev/null' : `a/${path}`}`, `+++ b/${path}`];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push(` ${a[i++]}`);
      j++;
    } else if (
      i < a.length &&
      (j >= b.length || ((lcs[i + 1] as number[])[j] as number) >= ((lcs[i] as number[])[j + 1] as number))
    )
      lines.push(`-${a[i++]}`);
    else lines.push(`+${b[j++]}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// The undo journal: each file's bytes before the session first changed it.

export class UndoJournal {
  private readonly before = new Map<string, Uint8Array | undefined>();

  async record(ws: Workspace, path: string): Promise<void> {
    if (!this.before.has(path)) this.before.set(path, await ws.readBytes(path));
  }

  paths(): string[] {
    return [...this.before.keys()].sort();
  }

  /** The file's bytes before the session first changed it: `existed: false` if it didn't exist then. */
  original(path: string): { existed: boolean; bytes?: Uint8Array } | undefined {
    if (!this.before.has(path)) return undefined;
    const bytes = this.before.get(path);
    return bytes === undefined ? { existed: false } : { existed: true, bytes };
  }

  /** Puts these files back (all of them when `paths` is absent); files that didn't exist are removed. */
  async undo(ws: Workspace, paths?: readonly string[]): Promise<string[]> {
    const restored = (paths ?? this.paths()).filter((p) => this.before.has(p)).sort();
    for (const path of restored) {
      const bytes = this.before.get(path);
      if (bytes === undefined) await ws.remove(path);
      else await ws.writeBytes(path, bytes);
      this.before.delete(path);
    }
    return restored;
  }

  /** Puts every file back. Returns the paths, sorted. */
  undoAll(ws: Workspace): Promise<string[]> {
    return this.undo(ws);
  }

  /** Keeps these files as they are now: undo leaves them alone from here on. */
  keep(paths: readonly string[]): string[] {
    const kept = paths.filter((p) => this.before.has(p)).sort();
    for (const path of kept) this.before.delete(path);
    return kept;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Running a tool.

export interface ToolResult {
  ok: boolean;
  output: string;
  changed?: { path: string; change: 'created' | 'modified' };
}

const encoder = new TextEncoder();
const clip = (s: string, limit: number) =>
  s.length <= limit ? s : `${s.slice(0, limit)}\n… (${s.length - limit} more characters not shown)`;
const tail = (s: string, limit: number) =>
  s.length <= limit ? s : `… (${s.length - limit} earlier characters not shown)\n${s.slice(-limit)}`;

/** The file a write or edit would produce, for the permission request's diff. */
export async function previewChange(
  ws: Workspace,
  name: ToolName,
  input: Record<string, unknown>,
): Promise<{ path: string; diff: string } | undefined> {
  try {
    const path = workspacePath(text(input, 'path'));
    const before = await ws.readText(path);
    const after =
      name === 'write_file'
        ? text(input, 'content')
        : (before ?? '').replace(text(input, 'old_text'), text(input, 'new_text'));
    return { path, diff: unifiedDiff(path, before, after) };
  } catch {
    return undefined;
  }
}

export async function runTool(
  ws: Workspace,
  journal: UndoJournal,
  name: ToolName,
  input: Record<string, unknown>,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ToolResult> {
  try {
    switch (name) {
      case 'read_file': {
        const path = workspacePath(text(input, 'path'));
        if (isSecretFile(path)) return { ok: false, output: `${path} holds secrets: it is never read.` };
        const content = await ws.readText(path);
        return content === undefined
          ? { ok: false, output: `No file ${path}.` }
          : { ok: true, output: clip(content, READ_LIMIT) };
      }
      case 'list_files':
        return { ok: true, output: clip((await ws.list()).join('\n'), READ_LIMIT) };
      case 'search': {
        const query = text(input, 'query');
        if (!query) return { ok: false, output: 'A query is required.' };
        const hits: string[] = [];
        for (const path of await ws.list()) {
          if (isSecretFile(path)) continue;
          const content = await ws.readText(path);
          if (!content || content.includes('\0')) continue;
          content.split('\n').forEach((line, n) => {
            if (line.includes(query)) hits.push(`${path}:${n + 1}: ${line.trim()}`);
          });
          if (hits.length > 500) break;
        }
        return { ok: true, output: hits.length ? clip(hits.join('\n'), READ_LIMIT) : 'No matches.' };
      }
      case 'edit_file': {
        const path = workspacePath(text(input, 'path'));
        const current = await ws.readText(path);
        const oldText = text(input, 'old_text');
        if (current === undefined) return { ok: false, output: `No file ${path}.` };
        if (!oldText || current.split(oldText).length !== 2)
          return { ok: false, output: 'old_text must appear exactly once in the file. Read it again.' };
        await journal.record(ws, path);
        await ws.writeBytes(path, encoder.encode(current.replace(oldText, text(input, 'new_text'))));
        return { ok: true, output: `Edited ${path}.`, changed: { path, change: 'modified' } };
      }
      case 'write_file': {
        const path = workspacePath(text(input, 'path'));
        const existed = (await ws.readBytes(path)) !== undefined;
        await journal.record(ws, path);
        await ws.writeBytes(path, encoder.encode(text(input, 'content')));
        return {
          ok: true,
          output: `Wrote ${path}.`,
          changed: { path, change: existed ? 'modified' : 'created' },
        };
      }
      case 'run_command': {
        const command = text(input, 'command');
        if (commandRisk(command) === 'never')
          return { ok: false, output: `Refused: \`${command}\` is never run.` };
        const result = await ws.exec(command, {
          timeoutMs: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        const status = result.timedOut
          ? 'timed out'
          : result.code === null
            ? 'stopped'
            : `exit code ${result.code}`;
        return { ok: result.code === 0, output: `${tail(result.output, OUTPUT_LIMIT)}\n(${status})` };
      }
    }
  } catch (error) {
    if (error instanceof PathError) return { ok: false, output: error.message };
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
