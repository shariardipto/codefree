// SPDX-License-Identifier: Apache-2.0
// A reference AgentEngine for tests: it plays scripted model turns over an in-memory workspace, applying the same
// rules every engine must (modes, permissions, command risk, undo). The contract suite runs against it, so the
// rules are pinned before the real engine (P2-04) exists, and clients can be tested without a model.
import {
  type AgentEngine,
  AgentError,
  type AgentEvent,
  type AgentMode,
  type CommandRisk,
  type PermissionDecision,
  type PermissionRequest,
  type SessionInfo,
  type SessionOptions,
  type ToolName,
} from '../types.js';

/** A model turn, in the same shape as e2e/lib/scripted-model.ts. */
export interface ScriptedTurn {
  content?: string;
  tool_calls?: Array<{ id: string; name: ToolName; arguments: Record<string, unknown> }>;
}

/** The fake's own command rating, for tests: the real one is commandRisk (P2-03). */
export function fakeCommandRisk(command: string): CommandRisk {
  if (/\bsudo\b|\bmkfs\b|:\(\)\s*\{/.test(command)) return 'never';
  if (/^(node --test|npm test|pnpm test)\b/.test(command.trim())) return 'safe';
  return 'ask';
}

interface Session {
  info: SessionInfo;
  events: AgentEvent[];
  allowEdits: boolean;
  allowSafeCommands: boolean;
  /** Each file's content before the session first changed it (undefined: it didn't exist). */
  journal: Map<string, string | undefined>;
  pending: Map<string, (decision: PermissionDecision | 'cancel') => void>;
  cancelled: boolean;
}

const lineDiff = (before: string | undefined, after: string) =>
  [...(before ?? '').split('\n').map((l) => `-${l}`), ...after.split('\n').map((l) => `+${l}`)].join('\n');

export class FakeEngine implements AgentEngine {
  private readonly sessions = new Map<string, Session>();
  private nextTurn = 0;
  private nextId = 0;

  constructor(
    private readonly turns: readonly ScriptedTurn[],
    readonly files: Map<string, string> = new Map(),
    private readonly now: () => number = Date.now,
  ) {}

  async createSession(options: SessionOptions): Promise<SessionInfo> {
    const at = this.now();
    const info: SessionInfo = {
      id: `session-${++this.nextId}`,
      title: options.title ?? 'New session',
      workspace: options.workspace,
      mode: options.mode ?? 'ask',
      model: options.model ?? 'codefree/coding',
      state: 'idle',
      createdAt: at,
      updatedAt: at,
    };
    this.sessions.set(info.id, {
      info,
      events: [],
      allowEdits: false,
      allowSafeCommands: false,
      journal: new Map(),
      pending: new Map(),
      cancelled: false,
    });
    return { ...info };
  }

  async listSessions(): Promise<SessionInfo[]> {
    return [...this.sessions.values()].map((s) => ({ ...s.info }));
  }

  async getSession(id: string) {
    const s = this.sessions.get(id);
    return s ? { info: { ...s.info }, events: [...s.events] } : undefined;
  }

  private session(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new AgentError('no_session', `No session ${id}.`);
    return s;
  }

  async setMode(sessionId: string, mode: AgentMode): Promise<void> {
    this.session(sessionId).info.mode = mode;
  }

  async respond(sessionId: string, permissionId: string, decision: PermissionDecision): Promise<void> {
    const resolve = this.session(sessionId).pending.get(permissionId);
    if (!resolve) throw new AgentError('no_permission', `No open permission ${permissionId}.`);
    resolve(decision);
  }

  async cancel(sessionId: string): Promise<void> {
    const s = this.session(sessionId);
    s.cancelled = true;
    for (const resolve of s.pending.values()) resolve('cancel');
  }

  async undoAll(sessionId: string): Promise<{ restored: string[] }> {
    const s = this.session(sessionId);
    const restored = [...s.journal.keys()].sort();
    for (const [path, before] of s.journal) {
      if (before === undefined) this.files.delete(path);
      else this.files.set(path, before);
    }
    s.journal.clear();
    return { restored };
  }

  async *prompt(sessionId: string, text: string): AsyncIterable<AgentEvent> {
    const s = this.session(sessionId);
    if (s.info.state === 'running' || s.info.state === 'waiting')
      throw new AgentError('busy', 'This session is already running a prompt.');
    s.cancelled = false;
    s.info.state = 'running';
    const emit = (event: AgentEvent) => {
      s.events.push(event);
      s.info.updatedAt = this.now();
      return event;
    };
    yield emit({ type: 'user', text });
    let reason: 'completed' | 'cancelled' = 'completed';
    try {
      turns: for (;;) {
        if (s.cancelled) {
          reason = 'cancelled';
          break;
        }
        const turn = this.turns[this.nextTurn++] ?? { content: 'Done.' };
        if (turn.content) yield emit({ type: 'text', text: turn.content });
        if (!turn.tool_calls?.length) break;
        for (const call of turn.tool_calls) {
          yield emit({ type: 'tool_call', id: call.id, name: call.name, input: call.arguments });
          const request = this.permissionFor(s, call.name, call.arguments);
          let allowed = request === null || request === 'run';
          let output = '';
          if (typeof request === 'string' && request !== 'run') {
            output = request; // refused outright
          } else if (request && typeof request === 'object') {
            const id = `perm-${call.id}`;
            const answer = new Promise<PermissionDecision | 'cancel'>((resolve) =>
              s.pending.set(id, resolve),
            );
            s.info.state = 'waiting';
            yield emit({ type: 'permission', id, request });
            const decision = await answer;
            s.pending.delete(id);
            s.info.state = 'running';
            if (decision === 'cancel') {
              reason = 'cancelled';
              yield emit({ type: 'tool_result', id: call.id, ok: false, output: 'Cancelled.' });
              break turns;
            }
            if (decision === 'allow_session') {
              if (request.kind === 'edit') s.allowEdits = true;
              else s.allowSafeCommands = true;
            }
            allowed = decision !== 'deny';
            if (!allowed) output = 'Denied by the user.';
          }
          if (allowed) {
            const result = this.run(s, call.name, call.arguments);
            yield emit({ type: 'tool_result', id: call.id, ok: result.ok, output: result.output });
            if (result.changed)
              yield emit({ type: 'file_changed', path: result.changed.path, change: result.changed.change });
          } else {
            yield emit({ type: 'tool_result', id: call.id, ok: false, output });
          }
        }
      }
    } finally {
      s.info.state = 'done';
      s.events.push({ type: 'done', reason });
    }
    yield { type: 'done', reason };
  }

  /** null: no permission needed; 'run': run it; a string: refused with that message; a request: ask. */
  private permissionFor(
    s: Session,
    name: ToolName,
    input: Record<string, unknown>,
  ): PermissionRequest | string | null {
    const edits = name === 'edit_file' || name === 'write_file';
    if (!edits && name !== 'run_command') return null;
    if (s.info.mode === 'plan') return 'Plan mode: no edits or commands. Describe the change instead.';
    if (edits) {
      if (s.info.mode === 'auto' || s.allowEdits) return 'run';
      const path = String(input.path ?? '');
      const after = this.preview(name, input);
      return { kind: 'edit', tool: name, path, diff: lineDiff(this.files.get(path), after ?? '') };
    }
    const command = String(input.command ?? '');
    const risk = fakeCommandRisk(command);
    if (risk === 'never') return `Refused: \`${command}\` is never run.`;
    if (risk === 'safe' && (s.info.mode === 'auto' || s.allowSafeCommands)) return 'run';
    return { kind: 'command', tool: name, command, risk };
  }

  private preview(name: ToolName, input: Record<string, unknown>): string | undefined {
    const path = String(input.path ?? '');
    if (name === 'write_file') return String(input.content ?? '');
    const current = this.files.get(path);
    return current?.replace(String(input.old_text ?? ''), String(input.new_text ?? ''));
  }

  private run(
    s: Session,
    name: ToolName,
    input: Record<string, unknown>,
  ): { ok: boolean; output: string; changed?: { path: string; change: 'created' | 'modified' } } {
    const path = String(input.path ?? '');
    switch (name) {
      case 'read_file': {
        const content = this.files.get(path);
        return content === undefined
          ? { ok: false, output: `No file ${path}.` }
          : { ok: true, output: content };
      }
      case 'list_files':
        return { ok: true, output: [...this.files.keys()].sort().join('\n') };
      case 'search': {
        const query = String(input.query ?? '');
        const hits = [...this.files].filter(([, c]) => c.includes(query)).map(([p]) => p);
        return { ok: true, output: hits.sort().join('\n') };
      }
      case 'edit_file': {
        const current = this.files.get(path);
        const oldText = String(input.old_text ?? '');
        if (current === undefined) return { ok: false, output: `No file ${path}.` };
        if (!oldText || current.split(oldText).length !== 2)
          return { ok: false, output: 'old_text must appear exactly once.' };
        if (!s.journal.has(path)) s.journal.set(path, current);
        this.files.set(path, current.replace(oldText, String(input.new_text ?? '')));
        return { ok: true, output: `Edited ${path}.`, changed: { path, change: 'modified' } };
      }
      case 'write_file': {
        const existed = this.files.has(path);
        if (!s.journal.has(path)) s.journal.set(path, this.files.get(path));
        this.files.set(path, String(input.content ?? ''));
        return {
          ok: true,
          output: `Wrote ${path}.`,
          changed: { path, change: existed ? 'modified' : 'created' },
        };
      }
      case 'run_command':
        return { ok: true, output: `$ ${String(input.command ?? '')}\n(ok)` };
    }
  }
}
