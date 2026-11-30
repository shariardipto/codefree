// SPDX-License-Identifier: Apache-2.0
// AgentEngine (doc/07-clients.md; ADR-015): the interface to Codefree's coding agent. Every client (the terminal,
// `serve --stdio`, VS Code) drives an engine through it and renders the same event stream, so engines stay
// replaceable and every client behaves the same. The contract suite (src/testing/contract.ts) pins the behaviour.

/**
 * - `ask`: Ask before edits (the default). Every edit and every risky command asks.
 * - `auto`: Edit automatically. Edits apply; risky commands still ask.
 * - `plan`: Plan. Read only: no edits and no commands, just a plan.
 */
export type AgentMode = 'ask' | 'auto' | 'plan';

/** The tools every engine offers (their names are part of the contract: e2e/gate-c/fixtures). */
export type ToolName = 'read_file' | 'list_files' | 'search' | 'edit_file' | 'write_file' | 'run_command';

/** safe: runs without asking (in auto mode); ask: always asks; never: refused outright. */
export type CommandRisk = 'safe' | 'ask' | 'never';

export interface SessionOptions {
  /** The workspace root. Every path the agent touches stays inside it. */
  workspace: string;
  mode?: AgentMode;
  /** The model, as the gateway names it: a profile like `codefree/coding`, or `provider/model`. */
  model?: string;
  title?: string;
}

export type SessionState = 'idle' | 'running' | 'waiting' | 'done';

export interface SessionInfo {
  id: string;
  title: string;
  workspace: string;
  mode: AgentMode;
  model: string;
  state: SessionState;
  createdAt: number;
  updatedAt: number;
}

export interface PermissionRequest {
  kind: 'edit' | 'command';
  tool: ToolName;
  /** For edits: the file, relative to the workspace. */
  path?: string;
  /** For edits: a unified diff of the change. */
  diff?: string;
  /** For commands. */
  command?: string;
  risk?: CommandRisk;
}

/** allow_session: allow this kind (edits, or safe-rated commands) for the rest of the session. */
export type PermissionDecision = 'allow' | 'allow_session' | 'deny';

/** A file the session changed, as it differs from before the session first touched it. */
export interface FileChange {
  path: string;
  change: 'created' | 'modified';
  /** The text before the change; absent for a file the session created. */
  before?: string;
}

export type DoneReason = 'completed' | 'cancelled' | 'failed' | 'max_turns';

export type AgentEvent =
  | { type: 'user'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: ToolName; input: Record<string, unknown> }
  | { type: 'permission'; id: string; request: PermissionRequest }
  | { type: 'tool_result'; id: string; ok: boolean; output: string }
  | { type: 'file_changed'; path: string; change: 'created' | 'modified' }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'done'; reason: DoneReason; error?: string };

export interface AgentEngine {
  createSession(options: SessionOptions): Promise<SessionInfo>;
  listSessions(): Promise<SessionInfo[]>;
  /** The session and every event it has produced, oldest first. */
  getSession(id: string): Promise<{ info: SessionInfo; events: AgentEvent[] } | undefined>;
  /** Runs one prompt. The stream ends with exactly one `done`. Permission events wait for respond(). */
  prompt(sessionId: string, text: string): AsyncIterable<AgentEvent>;
  respond(sessionId: string, permissionId: string, decision: PermissionDecision): Promise<void>;
  /** Stops a running prompt: the stream ends with `done` (cancelled). */
  cancel(sessionId: string): Promise<void>;
  setMode(sessionId: string, mode: AgentMode): Promise<void>;
  /** Puts back every file the session changed, as it was before the session first touched it. */
  undoAll(sessionId: string): Promise<{ restored: string[] }>;
  /** The files the session changed that still differ from how they were. For the diff review. */
  changes(sessionId: string): Promise<FileChange[]>;
  /** Accepts these files as they are: undo leaves them alone from now on. */
  keepFiles(sessionId: string, paths: string[]): Promise<{ kept: string[] }>;
  /** Rejects these files: each goes back to how it was before the session first touched it. */
  undoFiles(sessionId: string, paths: string[]): Promise<{ restored: string[] }>;
}

export class AgentError extends Error {
  override readonly name = 'AgentError';
  constructor(
    readonly code: 'no_session' | 'busy' | 'no_permission' | 'invalid',
    message: string,
  ) {
    super(message);
  }
}
