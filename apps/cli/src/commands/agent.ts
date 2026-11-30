// SPDX-License-Identifier: Apache-2.0
// The coding agent from the terminal (doc/07-clients.md): `code` (interactive), `run` (headless, JSON lines),
// `serve --stdio` (the engine over JSON-RPC, for VS Code) and `acp` (the Agent Client Protocol, for Zed, JetBrains and
// Neovim).
import {
  type AgentEvent,
  type AgentMode,
  type PermissionDecision,
  type PermissionRequest,
  serveAcp,
  serveEngine,
} from '@codefree/agent';
import { openAgent } from '../agent/open.js';
import { flag, has } from '../args.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import type { CliIo } from '../io.js';
import type { Ctx } from './common.js';

const MODES = new Set<AgentMode>(['ask', 'auto', 'plan']);

function modeOf(ctx: Ctx): AgentMode {
  const mode = flag(ctx.args, 'mode') ?? 'ask';
  if (!MODES.has(mode as AgentMode)) throw usageError('--mode must be ask, auto or plan.');
  return mode as AgentMode;
}

/** The workspace: `--cwd`, else the folder the command runs in. */
function rootOf(ctx: Ctx): string {
  const root = flag(ctx.args, 'cwd') ?? ctx.services.cwd;
  if (!root) throw usageError('Pass --cwd <folder>: the project the agent works in.');
  return root;
}

async function newSession(ctx: Ctx, task: string) {
  const agent = await openAgent(ctx);
  try {
    const session = await agent.engine.createSession({
      workspace: rootOf(ctx),
      mode: modeOf(ctx),
      title: task.split('\n')[0]?.slice(0, 80) || 'Agent session',
    });
    return { agent, session };
  } catch (error) {
    await agent.close();
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw usageError(`No folder ${rootOf(ctx)}.`);
    throw error;
  }
}

const firstLine = (text: string) => text.split('\n').find((l) => l.trim()) ?? '';

/** One event as the terminal shows it, or nothing. */
export function describeEvent(event: AgentEvent): string | undefined {
  switch (event.type) {
    case 'text':
      return event.text;
    case 'tool_call': {
      const input = event.input;
      const detail = input.command ?? input.path ?? input.query ?? '';
      return `> ${event.name}${detail ? ` ${String(detail)}` : ''}`;
    }
    case 'tool_result': {
      // A command's last line is its status: (exit code 0), (timed out)…
      const status = event.output.trimEnd().split('\n').at(-1) ?? '';
      if (/^\((exit code|timed out|stopped)/.test(status)) return `  ${status}`;
      return event.ok ? undefined : `  failed: ${firstLine(event.output)}`;
    }
    case 'file_changed':
      return `  ${event.change === 'created' ? '+' : '~'} ${event.path}`;
    case 'done':
      if (event.reason === 'completed') return undefined;
      return event.reason === 'failed'
        ? `The agent stopped: ${event.error ?? 'the model call failed'}`
        : event.reason === 'max_turns'
          ? 'The agent stopped: too many steps for one task.'
          : 'Cancelled.';
    default:
      return undefined;
  }
}

/** The exit code for a prompt that ended this way (doc/07-clients.md, CLI conventions). */
function stopped(done: Extract<AgentEvent, { type: 'done' }>): CliError {
  const message = done.error ?? `The agent stopped: ${done.reason}.`;
  const quota = done.reason === 'failed' && /rate-limited|quota/i.test(message);
  return new CliError(message, quota ? ExitCode.quotaOrPaused : ExitCode.error, done.reason, true);
}

/** Headless answers: edits with --allow-edits; commands rated safe with --allow-commands safe, any with all. */
function flagAnswer(request: PermissionRequest, edits: boolean, commands: string): PermissionDecision {
  if (request.kind === 'edit') return edits ? 'allow' : 'deny';
  if (commands === 'all' || (commands === 'safe' && request.risk === 'safe')) return 'allow';
  return 'deny';
}

/** `codefree run "<task>" [--json] [--cwd <dir>] [--model <name>] [--mode ask|auto|plan] [--allow-edits]
 *  [--allow-commands safe|all]`: one task, no questions asked. With --json, every event is a line of JSON. */
export async function run(ctx: Ctx, words: string[]): Promise<void> {
  const { io } = ctx.services;
  const json = has(ctx.args, 'json');
  const task = words.join(' ').trim() || (await io.readStdin()).trim();
  if (!task)
    throw usageError('Usage: codefree run "<task>" [--json] [--allow-edits] [--allow-commands safe|all]');
  const edits = has(ctx.args, 'allow-edits');
  const commands = flag(ctx.args, 'allow-commands') ?? 'none';
  if (!['none', 'safe', 'all'].includes(commands)) throw usageError('--allow-commands must be safe or all.');
  const { agent, session } = await newSession(ctx, task);
  const line = (data: object) => io.out(JSON.stringify(data));
  if (json) line({ type: 'session', session });
  let done: Extract<AgentEvent, { type: 'done' }> | undefined;
  try {
    for await (const event of agent.engine.prompt(session.id, task)) {
      if (json) line(event);
      else {
        const text = describeEvent(event);
        if (text) io.out(text);
      }
      if (event.type === 'permission') {
        const decision = flagAnswer(event.request, edits, commands);
        if (json) line({ type: 'answer', id: event.id, decision });
        else if (decision === 'deny')
          io.out(
            `  denied (${event.request.kind === 'edit' ? '--allow-edits' : '--allow-commands'} allows it)`,
          );
        await agent.engine.respond(session.id, event.id, decision);
      }
      if (event.type === 'done') done = event;
    }
  } finally {
    await agent.close();
  }
  if (done && done.reason !== 'completed') throw stopped(done);
}

async function askPermission(io: CliIo, request: PermissionRequest): Promise<PermissionDecision> {
  if (request.kind === 'edit') io.out(request.diff ?? `  edit ${request.path ?? ''}`);
  else io.out(`  $ ${request.command ?? ''}${request.risk === 'ask' ? '  (not a known-safe command)' : ''}`);
  const what = request.kind === 'edit' ? 'this edit' : 'this command';
  const answer = (await io.prompt(`Allow ${what}? [y]es / [a]lways this session / [n]o: `))
    .trim()
    .toLowerCase();
  return answer.startsWith('a') ? 'allow_session' : answer.startsWith('y') ? 'allow' : 'deny';
}

/** `codefree code [task]`: tasks one after another in one session, asking before edits; Undo all at the end. */
export async function code(ctx: Ctx, words: string[]): Promise<void> {
  const { io } = ctx.services;
  if (!io.interactive)
    throw usageError('`codefree code` is interactive. In scripts, use `codefree run "<task>" --json`.');
  let task = words.join(' ').trim();
  const { agent, session } = await newSession(ctx, task);
  io.out(`Agent in ${session.workspace} (${session.mode} mode, ${session.model}). An empty task finishes.`);
  let changed = false;
  try {
    for (;;) {
      if (!task) task = (await io.prompt('Task: ')).trim();
      if (!task) break;
      for await (const event of agent.engine.prompt(session.id, task)) {
        const text = describeEvent(event);
        if (text) io.out(text);
        if (event.type === 'file_changed') changed = true;
        if (event.type === 'permission')
          await agent.engine.respond(session.id, event.id, await askPermission(io, event.request));
      }
      task = '';
    }
    if (changed) {
      const answer = (await io.prompt('Keep the changes? [Y]es / [u]ndo all: ')).trim().toLowerCase();
      if (answer.startsWith('u')) {
        const { restored } = await agent.engine.undoAll(session.id);
        io.out(`Put back ${restored.length} file${restored.length === 1 ? '' : 's'}: ${restored.join(', ')}`);
      }
    }
  } finally {
    await agent.close();
  }
}

/** `codefree serve --stdio`: the engine over JSON-RPC 2.0 on stdin and stdout, one message per line. */
export async function serve(ctx: Ctx): Promise<void> {
  if (!has(ctx.args, 'stdio')) throw usageError('Usage: codefree serve --stdio');
  const stdio = ctx.services.stdio;
  if (!stdio) throw new CliError('This build cannot serve over stdio.', ExitCode.error, 'unsupported');
  const agent = await openAgent(ctx, { modelRequired: false });
  try {
    await serveEngine(
      agent.engine,
      { send: (message) => stdio.write(`${message}\n`), messages: stdio.lines },
      // Editors' inline completions: fill in the middle through the same in-process gateway.
      { complete: (params) => agent.complete(params) },
    );
  } finally {
    await agent.close();
  }
}

/** `codefree acp`: the agent for editors that speak the Agent Client Protocol, on stdin and stdout. */
export async function acp(ctx: Ctx): Promise<void> {
  const stdio = ctx.services.stdio;
  if (!stdio) throw new CliError('This build cannot serve over stdio.', ExitCode.error, 'unsupported');
  const agent = await openAgent(ctx, { modelRequired: false });
  try {
    await serveAcp(
      agent.engine,
      { send: (message) => stdio.write(`${message}\n`), messages: stdio.lines },
      { name: 'codefree', version: ctx.services.version },
    );
  } finally {
    await agent.close();
  }
}
