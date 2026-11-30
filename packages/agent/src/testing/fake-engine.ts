// SPDX-License-Identifier: Apache-2.0
// A reference AgentEngine for tests: it plays scripted model turns instead of calling a model, and otherwise uses
// the real rules (tools.ts: the permission gate, the tools, the undo journal) over a Workspace. The contract suite
// runs against it, and clients can be tested with it before a model is involved.
import { type Allowances, gate, previewChange, runTool, UndoJournal } from '../tools.js';
import {
  type AgentEngine,
  AgentError,
  type AgentEvent,
  type AgentMode,
  type DoneReason,
  type PermissionDecision,
  type PermissionRequest,
  type SessionInfo,
  type SessionOptions,
  type ToolName,
} from '../types.js';
import { MemoryWorkspace, type Workspace } from '../workspace.js';

/** A model turn, in the same shape as e2e/lib/scripted-model.ts. */
export interface ScriptedTurn {
  content?: string;
  tool_calls?: Array<{ id: string; name: ToolName; arguments: Record<string, unknown> }>;
}

interface Session {
  info: SessionInfo;
  events: AgentEvent[];
  allowed: Allowances;
  journal: UndoJournal;
  pending: Map<string, (decision: PermissionDecision | 'cancel') => void>;
  cancelled: boolean;
}

export class FakeEngine implements AgentEngine {
  private readonly sessions = new Map<string, Session>();
  private readonly workspace: Workspace;
  private nextTurn = 0;
  private nextId = 0;

  /** `files` (a Map) makes a MemoryWorkspace over it; or pass any Workspace. */
  constructor(
    private readonly turns: readonly ScriptedTurn[],
    files: Map<string, string> | Workspace = new Map(),
    private readonly now: () => number = Date.now,
  ) {
    this.workspace = files instanceof Map ? new MemoryWorkspace(files) : files;
  }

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
      allowed: { edits: false, safeCommands: false },
      journal: new UndoJournal(),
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
    return { restored: await this.session(sessionId).journal.undoAll(this.workspace) };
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
    let reason: DoneReason = 'completed';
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
          const decision = gate(s.info.mode, s.allowed, call.name, call.arguments);
          if (decision.action === 'refuse') {
            yield emit({ type: 'tool_result', id: call.id, ok: false, output: decision.message });
            continue;
          }
          if (decision.action === 'ask') {
            const preview =
              decision.kind === 'edit'
                ? await previewChange(this.workspace, call.name, call.arguments)
                : undefined;
            const request: PermissionRequest =
              decision.kind === 'edit'
                ? {
                    kind: 'edit',
                    tool: call.name,
                    ...(preview ?? { path: String(call.arguments.path ?? '') }),
                  }
                : {
                    kind: 'command',
                    tool: call.name,
                    command: String(call.arguments.command ?? ''),
                    ...(decision.risk ? { risk: decision.risk } : {}),
                  };
            const id = `perm-${call.id}`;
            const answer = new Promise<PermissionDecision | 'cancel'>((resolve) =>
              s.pending.set(id, resolve),
            );
            s.info.state = 'waiting';
            yield emit({ type: 'permission', id, request });
            const given = await answer;
            s.pending.delete(id);
            s.info.state = 'running';
            if (given === 'cancel') {
              reason = 'cancelled';
              yield emit({ type: 'tool_result', id: call.id, ok: false, output: 'Cancelled.' });
              break turns;
            }
            if (given === 'deny') {
              yield emit({ type: 'tool_result', id: call.id, ok: false, output: 'Denied by the user.' });
              continue;
            }
            if (given === 'allow_session') {
              if (request.kind === 'edit') s.allowed.edits = true;
              else if (request.risk === 'safe') s.allowed.safeCommands = true;
            }
          }
          const result = await runTool(this.workspace, s.journal, call.name, call.arguments);
          yield emit({ type: 'tool_result', id: call.id, ok: result.ok, output: result.output });
          if (result.changed)
            yield emit({ type: 'file_changed', path: result.changed.path, change: result.changed.change });
        }
      }
    } finally {
      s.info.state = 'done';
      s.events.push({ type: 'done', reason });
    }
    yield { type: 'done', reason };
  }
}
