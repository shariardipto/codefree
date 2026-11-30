// SPDX-License-Identifier: Apache-2.0
// Terminal I/O behind an interface, so every command runs the same in tests and in the binary.
import { CliError, ExitCode } from './errors.js';

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  /** Interactive only (a TTY, and CI isn't set). */
  prompt(question: string, options?: { secret?: boolean }): Promise<string>;
  /** All of stdin, for --passphrase-stdin and --key-stdin. */
  readStdin(): Promise<string>;
  interactive: boolean;
  openUrl?(url: string): Promise<void>;
}

/** Prompts, or explains how to pass the value non-interactively (doc/07: no prompts when CI=true). */
export async function ask(io: CliIo, question: string, how: string, secret = false): Promise<string> {
  if (!io.interactive) throw new CliError(`Can't prompt here (${how}).`, ExitCode.usage, 'not_interactive');
  return (await io.prompt(question, { secret })).trim();
}

/** An in-memory terminal for tests: scripted answers and stdin, captured output. */
export class MemoryIo implements CliIo {
  readonly stdout: string[] = [];
  readonly stderr: string[] = [];
  readonly opened: string[] = [];
  /** Every question asked, answered or not. */
  readonly asked: string[] = [];
  constructor(
    private readonly answers: string[] = [],
    /** What --passphrase-stdin and --key-stdin read; tests change it between commands. */
    public stdin = '',
    readonly interactive = true,
  ) {}
  out(text: string): void {
    this.stdout.push(text);
  }
  err(text: string): void {
    this.stderr.push(text);
  }
  async prompt(question: string): Promise<string> {
    this.asked.push(question);
    const answer = this.answers.shift();
    if (answer === undefined) throw new Error(`No scripted answer for: ${question}`);
    return answer;
  }
  async readStdin(): Promise<string> {
    return this.stdin;
  }
  async openUrl(url: string): Promise<void> {
    this.opened.push(url);
  }
  /** Parsed JSON of the last stdout write. */
  json<T = Record<string, unknown>>(): T {
    return JSON.parse(this.stdout.at(-1) ?? 'null') as T;
  }
}

/** The lines of a byte stream, without their line ends. Reads only while iterated, so no line is dropped. */
export async function* readLines(stream: AsyncIterable<Uint8Array | string>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let end = buffer.indexOf('\n');
    while (end >= 0) {
      yield buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer) yield buffer.replace(/\r$/, '');
}
