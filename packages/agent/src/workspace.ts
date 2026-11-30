// SPDX-License-Identifier: Apache-2.0
// The Workspace: the only way the agent touches files or runs commands (R6: packages stay runtime-neutral). The CLI
// implements it on disk (apps/cli/src/agent/workspace.ts), checking symlinks against the root; tests use
// MemoryWorkspace. Paths given to it are already workspace-relative (safety.ts, workspacePath).

export interface ExecResult {
  /** null when the command was stopped (timeout or cancel). */
  code: number | null;
  /** stdout and stderr, interleaved as they came. */
  output: string;
  timedOut: boolean;
}

export interface Workspace {
  /** The absolute root, for display and for createSession. */
  readonly root: string;
  /** UTF-8 text, or undefined if the file doesn't exist. */
  readText(path: string): Promise<string | undefined>;
  readBytes(path: string): Promise<Uint8Array | undefined>;
  /** Creates parent folders as needed. */
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  /** Every file, workspace-relative with forward slashes, skipping .git, node_modules and other ignored folders. */
  list(): Promise<string[]>;
  /** Runs a shell command in the root. */
  exec(command: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<ExecResult>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** An in-memory workspace for tests and the reference engine. `exec` answers from a callback. */
export class MemoryWorkspace implements Workspace {
  constructor(
    readonly files: Map<string, string> = new Map(),
    private readonly run: (command: string) => ExecResult = (command) => ({
      code: 0,
      output: `$ ${command}\n(ok)`,
      timedOut: false,
    }),
    readonly root = '/workspace',
  ) {}

  async readText(path: string) {
    return this.files.get(path);
  }
  async readBytes(path: string) {
    const text = this.files.get(path);
    return text === undefined ? undefined : encoder.encode(text);
  }
  async writeBytes(path: string, bytes: Uint8Array) {
    this.files.set(path, decoder.decode(bytes));
  }
  async remove(path: string) {
    this.files.delete(path);
  }
  async list() {
    return [...this.files.keys()].sort();
  }
  async exec(command: string) {
    return this.run(command);
  }
}
