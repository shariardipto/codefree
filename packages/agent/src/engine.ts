// SPDX-License-Identifier: Apache-2.0
// Codefree's agent engine (doc/07-clients.md; ADR-015): the tool loop behind every client. Models are reached only
// through a ModelClient (model.ts: the local gateway); files and commands only through the session's Workspace, under
// the shared rules (tools.ts: the permission gate, the tools, the undo journal).
//   - Tool calls are OpenAI Chat tools. When the gateway says no route for the model has tool calling, the session
//     switches to text actions: the tools are described in the system prompt, and calls to them are recovered from
//     the model's text (recoverToolCalls; declared tools only).
//   - Context: the history has a size budget. Past it, the oldest tool outputs are trimmed first; the latest stay.
//   - Cancel stops the model call and any running command, answers an open permission, and ends with done.
import { recoverToolCalls } from '@codefree/gateway-core';
import { type ChatMessage, type ModelClient, ModelError, type ToolSpec } from './model.js';
import { type Allowances, gate, previewChange, runTool, TOOL_DEFINITIONS, UndoJournal } from './tools.js';
import {
  type AgentEngine,
  AgentError,
  type AgentEvent,
  type AgentMode,
  type DoneReason,
  type FileChange,
  type PermissionDecision,
  type PermissionRequest,
  type SessionInfo,
  type SessionOptions,
  type ToolName,
} from './types.js';
import type { Workspace } from './workspace.js';

export interface EngineOptions {
  model: ModelClient;
  /** Opens the workspace a session works in, from SessionOptions.workspace. */
  workspace(root: string): Workspace | Promise<Workspace>;
  /** Model calls per prompt before it ends with done (max_turns). */
  maxTurns?: number;
  /** The history's budget in characters (about 4 per token). */
  contextChars?: number;
  /** Start sessions with text actions, for models known to lack tool calling. */
  textActions?: boolean;
  /** Where sessions and their events are kept (the CLI: its SQLite database). */
  store?: SessionStore;
  /** The model for sessions that don't name one. */
  defaultModel?: string;
  now?: () => number;
  newId?: () => string;
}

/** Keeps sessions and their events. A session is saved when it starts and when its state or mode changes. */
export interface SessionStore {
  saveSession(info: SessionInfo): Promise<void>;
  addEvent(sessionId: string, seq: number, event: AgentEvent): Promise<void>;
  listSessions(): Promise<SessionInfo[]>;
  getSession(id: string): Promise<{ info: SessionInfo; events: AgentEvent[] } | undefined>;
}

export const MAX_TURNS = 50;
export const CONTEXT_CHARS = 200_000;
/** Tool outputs that are never trimmed: the latest ones. */
const KEEP_OUTPUTS = 2;
const TRIMMED = '[Trimmed to save context. Run the tool again if you need this output.]';

const TOOL_NAMES = new Set<string>(TOOL_DEFINITIONS.map((t) => t.name));
const READ_ONLY = new Set<string>(['read_file', 'list_files', 'search']);

interface Entry {
  message: ChatMessage;
  /** For a tool output: the message that replaces it when the budget trims it. */
  trimmed?: ChatMessage;
}

interface Session {
  info: SessionInfo;
  events: AgentEvent[];
  history: Entry[];
  workspace: Workspace;
  allowed: Allowances;
  journal: UndoJournal;
  pending: Map<string, (decision: PermissionDecision | 'cancel') => void>;
  textActions: boolean;
  controller: AbortController;
  cancelled: boolean;
}

interface Call {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Why the call can't run as given. */
  invalid?: string;
}

interface Outcome {
  ok: boolean;
  output: string;
  changed?: { path: string; change: 'created' | 'modified' };
  cancelled?: boolean;
}

const decoder = new TextDecoder();
const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseCall(call: { id: string; name: string; arguments: string }): Call {
  let input: unknown;
  try {
    input = JSON.parse(call.arguments.trim() || '{}');
  } catch {
    return { id: call.id, name: call.name, input: {}, invalid: 'The arguments were not valid JSON.' };
  }
  return isObject(input)
    ? { id: call.id, name: call.name, input }
    : { id: call.id, name: call.name, input: {}, invalid: 'The arguments must be a JSON object.' };
}

function toolsFor(mode: AgentMode): ToolSpec[] {
  return TOOL_DEFINITIONS.filter((t) => mode !== 'plan' || READ_ONLY.has(t.name)).map((t) => ({ ...t }));
}

export function systemPrompt(info: SessionInfo, textActions: boolean): string {
  const lines = [
    "You are Codefree's coding agent, working in a project on the user's machine.",
    'Use the tools to read, search and change files and to run commands. Paths are relative to the project root.',
    'Read the code before you change it. Make the smallest change that does the job, then run the tests if the project has any.',
    'When you are done, reply with a short summary and no tool calls.',
  ];
  if (info.mode === 'plan')
    lines.push(
      'Plan mode: you can only read and search. Do not edit files or run commands. Reply with a step-by-step plan.',
    );
  else
    lines.push(
      'The user may have to approve edits and commands. If one is denied, do not retry it: carry on another way or explain.',
    );
  if (textActions) {
    lines.push(
      '',
      'To use a tool, write one call per tool, exactly like this:',
      '<tool_call>{"name": "read_file", "arguments": {"path": "src/app.js"}}</tool_call>',
      'You can make several calls in one reply. Their results come back in the next message.',
      'Tools:',
      ...toolsFor(info.mode).map((t) => {
        const properties = isObject(t.parameters.properties) ? Object.keys(t.parameters.properties) : [];
        return `- ${t.name}(${properties.join(', ')}): ${t.description}`;
      }),
    );
  }
  return lines.join('\n');
}

const size = (message: ChatMessage) => JSON.stringify(message).length;

/** Trims the oldest tool outputs until the history fits the budget. The latest outputs are kept. */
function fitContext(history: Entry[], budget: number): void {
  let total = history.reduce((n, e) => n + size(e.message), 0);
  if (total <= budget) return;
  const outputs = history.filter((e) => e.trimmed);
  for (const entry of outputs.slice(0, Math.max(0, outputs.length - KEEP_OUTPUTS))) {
    if (total <= budget) return;
    const replacement = entry.trimmed as ChatMessage;
    total -= size(entry.message) - size(replacement);
    entry.message = replacement;
    delete entry.trimmed;
  }
}

export class Engine implements AgentEngine {
  private readonly sessions = new Map<string, Session>();
  private readonly maxTurns: number;
  private readonly contextChars: number;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly options: EngineOptions) {
    this.maxTurns = options.maxTurns ?? MAX_TURNS;
    this.contextChars = options.contextChars ?? CONTEXT_CHARS;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => crypto.randomUUID());
  }

  async createSession(options: SessionOptions): Promise<SessionInfo> {
    const workspace = await this.options.workspace(options.workspace);
    const at = this.now();
    const info: SessionInfo = {
      id: this.newId(),
      title: options.title ?? 'New session',
      workspace: options.workspace,
      mode: options.mode ?? 'ask',
      model: options.model ?? this.options.defaultModel ?? 'codefree/coding',
      state: 'idle',
      createdAt: at,
      updatedAt: at,
    };
    this.sessions.set(info.id, {
      info,
      events: [],
      history: [],
      workspace,
      allowed: { edits: false, safeCommands: false },
      journal: new UndoJournal(),
      pending: new Map(),
      textActions: this.options.textActions ?? false,
      controller: new AbortController(),
      cancelled: false,
    });
    await this.options.store?.saveSession({ ...info });
    return { ...info };
  }

  async listSessions(): Promise<SessionInfo[]> {
    const live = [...this.sessions.values()].map((s) => ({ ...s.info }));
    const stored = (await this.options.store?.listSessions()) ?? [];
    const ids = new Set(live.map((s) => s.id));
    return [...live, ...stored.filter((s) => !ids.has(s.id))];
  }

  /** A session of this engine, or one from the store (read only: a stored session can't be prompted here). */
  async getSession(id: string) {
    const s = this.sessions.get(id);
    if (s) return { info: { ...s.info }, events: [...s.events] };
    return this.options.store?.getSession(id);
  }

  private session(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new AgentError('no_session', `No session ${id}.`);
    return s;
  }

  async setMode(sessionId: string, mode: AgentMode): Promise<void> {
    const s = this.session(sessionId);
    s.info.mode = mode;
    await this.options.store?.saveSession({ ...s.info });
  }

  async respond(sessionId: string, permissionId: string, decision: PermissionDecision): Promise<void> {
    const resolve = this.session(sessionId).pending.get(permissionId);
    if (!resolve) throw new AgentError('no_permission', `No open permission ${permissionId}.`);
    resolve(decision);
  }

  async cancel(sessionId: string): Promise<void> {
    const s = this.session(sessionId);
    if (s.info.state !== 'running' && s.info.state !== 'waiting') return;
    s.cancelled = true;
    s.controller.abort();
    for (const resolve of s.pending.values()) resolve('cancel');
  }

  /** A session that isn't running a prompt: its files may be undone or kept. */
  private idle(sessionId: string): Session {
    const s = this.session(sessionId);
    if (s.info.state === 'running' || s.info.state === 'waiting')
      throw new AgentError('busy', 'Wait for the prompt to finish, or cancel it, first.');
    return s;
  }

  async undoAll(sessionId: string): Promise<{ restored: string[] }> {
    const s = this.idle(sessionId);
    return { restored: await s.journal.undoAll(s.workspace) };
  }

  async undoFiles(sessionId: string, paths: string[]): Promise<{ restored: string[] }> {
    const s = this.idle(sessionId);
    return { restored: await s.journal.undo(s.workspace, paths) };
  }

  async keepFiles(sessionId: string, paths: string[]): Promise<{ kept: string[] }> {
    return { kept: this.idle(sessionId).journal.keep(paths) };
  }

  async changes(sessionId: string): Promise<FileChange[]> {
    const s = this.session(sessionId);
    const out: FileChange[] = [];
    for (const path of s.journal.paths()) {
      const original = s.journal.original(path);
      const now = await s.workspace.readBytes(path);
      if (!original || now === undefined) continue;
      if (original.existed && original.bytes && sameBytes(original.bytes, now)) continue;
      out.push(
        original.existed
          ? { path, change: 'modified', before: decoder.decode(original.bytes) }
          : { path, change: 'created' },
      );
    }
    return out;
  }

  /** One model call: the next reply's text and tool calls. Switches the session to text actions if it must. */
  private async ask(s: Session): Promise<{ text: string; raw: string; calls: Call[]; usage?: AgentEvent }> {
    for (;;) {
      fitContext(s.history, this.contextChars);
      const tools = toolsFor(s.info.mode);
      const messages: ChatMessage[] = [
        { role: 'system', content: systemPrompt(s.info, s.textActions) },
        ...s.history.map((e) => e.message),
      ];
      try {
        const reply = await this.options.model(
          { model: s.info.model, messages, ...(s.textActions ? {} : { tools }) },
          s.controller.signal,
        );
        let text = reply.text;
        let calls = reply.toolCalls;
        if (calls.length === 0) {
          const recovered = recoverToolCalls(text, { tools: tools.map((t) => t.name) });
          if (recovered) {
            text = recovered.text;
            calls = recovered.calls;
          }
        }
        return {
          text: text.trim(),
          raw: reply.text,
          calls: calls.map(parseCall),
          ...(reply.usage ? { usage: { type: 'usage', ...reply.usage } as AgentEvent } : {}),
        };
      } catch (error) {
        if (error instanceof ModelError && error.toolsUnsupported && !s.textActions) {
          s.textActions = true;
          continue;
        }
        throw error;
      }
    }
  }

  /** Runs one tool call behind the permission gate. Yields the permission event when it has to ask. */
  private async *runCall(
    s: Session,
    call: Call,
    emit: (event: AgentEvent) => Promise<AgentEvent>,
  ): AsyncGenerator<AgentEvent, Outcome> {
    if (!TOOL_NAMES.has(call.name))
      return {
        ok: false,
        output: `There is no tool ${call.name}. The tools are: ${[...TOOL_NAMES].join(', ')}.`,
      };
    if (call.invalid) return { ok: false, output: call.invalid };
    const name = call.name as ToolName;
    const decision = gate(s.info.mode, s.allowed, name, call.input);
    if (decision.action === 'refuse') return { ok: false, output: decision.message };
    if (decision.action === 'ask') {
      const preview =
        decision.kind === 'edit' ? await previewChange(s.workspace, name, call.input) : undefined;
      const request: PermissionRequest =
        decision.kind === 'edit'
          ? { kind: 'edit', tool: name, ...(preview ?? { path: String(call.input.path ?? '') }) }
          : {
              kind: 'command',
              tool: name,
              command: String(call.input.command ?? ''),
              ...(decision.risk ? { risk: decision.risk } : {}),
            };
      const id = `perm-${call.id}`;
      const answer = new Promise<PermissionDecision | 'cancel'>((resolve) => s.pending.set(id, resolve));
      s.info.state = 'waiting';
      yield await emit({ type: 'permission', id, request });
      const given = await answer;
      s.pending.delete(id);
      s.info.state = 'running';
      if (given === 'cancel') return { ok: false, output: 'Cancelled.', cancelled: true };
      if (given === 'deny') return { ok: false, output: 'Denied by the user.' };
      if (given === 'allow_session') {
        if (request.kind === 'edit') s.allowed.edits = true;
        else if (request.risk === 'safe') s.allowed.safeCommands = true;
      }
    }
    const result = await runTool(s.workspace, s.journal, name, call.input, { signal: s.controller.signal });
    return s.cancelled ? { ...result, cancelled: true } : result;
  }

  async *prompt(sessionId: string, text: string): AsyncIterable<AgentEvent> {
    const s = this.session(sessionId);
    if (s.info.state === 'running' || s.info.state === 'waiting')
      throw new AgentError('busy', 'This session is already running a prompt.');
    s.cancelled = false;
    s.controller = new AbortController();
    s.info.state = 'running';
    const store = this.options.store;
    const emit = async (event: AgentEvent) => {
      s.events.push(event);
      s.info.updatedAt = this.now();
      await store?.addEvent(s.info.id, s.events.length - 1, event);
      return event;
    };
    await store?.saveSession({ ...s.info });
    yield await emit({ type: 'user', text });
    s.history.push({ message: { role: 'user', content: text } });
    let reason: DoneReason = 'completed';
    let error: string | undefined;
    try {
      turns: for (let turn = 0; ; turn++) {
        if (s.cancelled) {
          reason = 'cancelled';
          break;
        }
        if (turn >= this.maxTurns) {
          reason = 'max_turns';
          break;
        }
        let reply: Awaited<ReturnType<Engine['ask']>>;
        try {
          reply = await this.ask(s);
        } catch (e) {
          if (s.cancelled) reason = 'cancelled';
          else {
            reason = 'failed';
            error = e instanceof Error ? e.message : String(e);
          }
          break;
        }
        if (reply.usage) yield await emit(reply.usage);
        if (reply.text) yield await emit({ type: 'text', text: reply.text });
        s.history.push({
          message: s.textActions
            ? { role: 'assistant', content: reply.raw }
            : {
                role: 'assistant',
                content: reply.text || null,
                ...(reply.calls.length
                  ? {
                      tool_calls: reply.calls.map((c) => ({
                        id: c.id,
                        type: 'function' as const,
                        function: { name: c.name, arguments: JSON.stringify(c.input) },
                      })),
                    }
                  : {}),
              },
        });
        if (reply.calls.length === 0) break;
        for (const [index, call] of reply.calls.entries()) {
          yield await emit({
            type: 'tool_call',
            id: call.id,
            name: call.name as ToolName,
            input: call.input,
          });
          const outcome = yield* this.runCall(s, call, emit);
          yield await emit({ type: 'tool_result', id: call.id, ok: outcome.ok, output: outcome.output });
          this.recordResult(s, call, outcome.ok, outcome.output);
          if (outcome.changed)
            yield await emit({
              type: 'file_changed',
              path: outcome.changed.path,
              change: outcome.changed.change,
            });
          if (outcome.cancelled) {
            // The history must answer every call, or the next prompt's request is malformed.
            for (const rest of reply.calls.slice(index + 1)) this.recordResult(s, rest, false, 'Cancelled.');
            reason = 'cancelled';
            break turns;
          }
        }
      }
    } finally {
      s.pending.clear();
      s.info.state = 'done';
      const done: AgentEvent = { type: 'done', reason, ...(error ? { error } : {}) };
      await emit(done);
      await store?.saveSession({ ...s.info });
    }
    yield { type: 'done', reason, ...(error ? { error } : {}) };
  }

  private recordResult(s: Session, call: Call, ok: boolean, output: string): void {
    if (s.textActions) {
      const open = `<tool_result id="${call.id}" name="${call.name}" ok="${ok}">`;
      s.history.push({
        message: { role: 'user', content: `${open}\n${output}\n</tool_result>` },
        trimmed: { role: 'user', content: `${open}${TRIMMED}</tool_result>` },
      });
    } else {
      s.history.push({
        message: { role: 'tool', tool_call_id: call.id, content: output },
        trimmed: { role: 'tool', tool_call_id: call.id, content: TRIMMED },
      });
    }
  }
}
