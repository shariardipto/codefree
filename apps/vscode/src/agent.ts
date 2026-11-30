// SPDX-License-Identifier: Apache-2.0
// The panel's agent (doc/07-clients.md, VS Code): one session at a time on the engine behind `serve --stdio`, the
// three modes, permissions answered from the panel, and the review at the end of each run: every changed file can
// be compared with how it was, kept or undone, one by one or all at once. No vscode import: tests drive it directly.
import type {
  AgentEngine,
  AgentEvent,
  AgentMode,
  DoneReason,
  FileChange,
  PermissionDecision,
  SessionInfo,
} from '@codefree/agent/types';

export interface AgentState {
  running: boolean;
  mode: AgentMode;
  /** Files the session changed that aren't kept or undone yet. */
  changes: Array<{ path: string; change: FileChange['change'] }>;
}

export interface AgentView {
  /** Each engine event, as it happens. */
  event(event: AgentEvent): void;
  /** Whenever the state changes. */
  state(state: AgentState): void;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class AgentController {
  private session?: SessionInfo;
  private running = false;
  private mode: AgentMode = 'ask';
  private files: FileChange[] = [];

  constructor(
    private readonly engine: AgentEngine,
    private readonly options: { workspace: string; model?: string; view: AgentView },
  ) {}

  state(): AgentState {
    return {
      running: this.running,
      mode: this.mode,
      changes: this.files.map(({ path, change }) => ({ path, change })),
    };
  }

  private publish() {
    this.options.view.state(this.state());
  }

  async setMode(mode: AgentMode): Promise<void> {
    this.mode = mode;
    if (this.session) await this.engine.setMode(this.session.id, mode);
    this.publish();
  }

  /** Runs one prompt to its end, in the current session (a new one the first time). */
  async send(text: string): Promise<DoneReason> {
    const prompt = text.trim();
    if (!prompt) throw new Error('Write a task or a question first.');
    if (this.running) throw new Error('The agent is still working: wait for it, or stop it.');
    this.running = true;
    this.publish();
    let reason: DoneReason = 'failed';
    try {
      this.session ??= await this.engine.createSession({
        workspace: this.options.workspace,
        mode: this.mode,
        title: prompt.split('\n')[0]?.slice(0, 80) || 'VS Code',
        ...(this.options.model ? { model: this.options.model } : {}),
      });
      for await (const event of this.engine.prompt(this.session.id, prompt)) {
        this.options.view.event(event);
        if (event.type === 'done') reason = event.reason;
      }
    } catch (error) {
      this.options.view.event({ type: 'done', reason: 'failed', error: messageOf(error) });
    } finally {
      this.running = false;
      await this.refresh();
    }
    return reason;
  }

  async respond(permissionId: string, decision: PermissionDecision): Promise<void> {
    if (this.session) await this.engine.respond(this.session.id, permissionId, decision);
  }

  async stop(): Promise<void> {
    if (this.session && this.running) await this.engine.cancel(this.session.id);
  }

  /** Reads the session's changes again. */
  async refresh(): Promise<void> {
    this.files = this.session ? await this.engine.changes(this.session.id).catch(() => this.files) : [];
    this.publish();
  }

  /** The file's text before the session changed it: '' for a file it created, undefined if it isn't changed. */
  original(path: string): string | undefined {
    const file = this.files.find((f) => f.path === path);
    return file ? (file.before ?? '') : undefined;
  }

  async keep(paths: string[]): Promise<string[]> {
    if (!this.session) return [];
    const { kept } = await this.engine.keepFiles(this.session.id, paths);
    await this.refresh();
    return kept;
  }

  async undo(paths: string[]): Promise<string[]> {
    if (!this.session) return [];
    const { restored } = await this.engine.undoFiles(this.session.id, paths);
    await this.refresh();
    return restored;
  }

  async keepAll(): Promise<string[]> {
    return this.keep(this.files.map((f) => f.path));
  }

  async undoAll(): Promise<string[]> {
    if (!this.session) return [];
    const { restored } = await this.engine.undoAll(this.session.id);
    await this.refresh();
    return restored;
  }

  /** Starts over with a new session. Changes not kept or undone stay as they are. */
  newSession(): void {
    if (this.running) throw new Error('Stop the agent first.');
    this.session = undefined;
    this.files = [];
    this.publish();
  }
}
