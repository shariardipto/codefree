// SPDX-License-Identifier: Apache-2.0
// The desktop app's account API, through `codefree bridge --stdio` (doc/07-clients.md, desktop). REVIEW REQUIRED
// (session code). The CLI adds its session; this process and the page never see the token. One bridge runs while
// the app does, and starts again if it exits.
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Cli } from './sidecar.js';
import type { TrayStats } from './tray.js';

interface Answer {
  id: number;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  signedIn?: boolean;
  url?: string;
  token?: string;
  signature?: string;
  /** The tray's numbers (kind: stats). */
  requests?: number;
  /** The local API key for apps (kind: apiKey). */
  base_url?: string;
  key?: string;
}

const TIMEOUT_MS = 60_000;
/** Statuses whose responses have no body. */
const EMPTY = new Set([101, 204, 205, 304]);

const failed = (id: number, message: string): Answer => ({
  id,
  status: 502,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ error: { code: 'cli_unavailable', message } }),
});

export class CliBridge {
  private child: ChildProcessWithoutNullStreams | undefined;
  private next = 1;
  private readonly waiting = new Map<number, (answer: Answer) => void>();

  constructor(private readonly cli: Cli) {}

  private start(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const child = spawn(this.cli.command, [...this.cli.args, 'bridge', '--stdio'], {
      env: { ...process.env, CI: 'true' },
      windowsHide: true,
      shell: false,
    });
    child.stderr.resume();
    // A CLI that exits at once closes the pipe under the write; the exit handler answers what was waiting.
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => {
      let answer: Answer;
      try {
        answer = JSON.parse(line) as Answer;
      } catch {
        return;
      }
      this.waiting.get(answer.id)?.(answer);
      this.waiting.delete(answer.id);
    });
    const gone = () => {
      if (this.child !== child) return;
      this.child = undefined;
      for (const [id, done] of this.waiting) done(failed(id, 'The codefree CLI stopped. Try again.'));
      this.waiting.clear();
    };
    child.on('exit', gone);
    child.on('error', gone);
    this.child = child;
    return child;
  }

  private call(message: Record<string, unknown>): Promise<Answer> {
    const id = this.next++;
    return new Promise((done) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        done(failed(id, 'The codefree CLI did not answer.'));
      }, TIMEOUT_MS);
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        done(answer);
      });
      this.start().stdin.write(`${JSON.stringify({ ...message, id })}\n`);
    });
  }

  /** Whether the CLI holds a session: a local check, no request to the server. */
  async signedIn(): Promise<boolean> {
    return (await this.call({ kind: 'session' })).signedIn === true;
  }

  /** A page's /api/v1/* request, answered by the server through the CLI. */
  async api(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text();
    // The settings' versions only (If-Match, If-None-Match); the CLI drops anything else.
    const headers: Record<string, string> = {};
    for (const name of ['if-match', 'if-none-match']) {
      const value = request.headers.get(name);
      if (value) headers[name] = value;
    }
    const answer = await this.call({
      kind: 'api',
      method: request.method,
      path: `${url.pathname}${url.search}`,
      ...(body === undefined ? {} : { body }),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
    const status = answer.status ?? 502;
    return new Response(EMPTY.has(status) ? null : (answer.body ?? ''), {
      status,
      headers: answer.headers ?? {},
    });
  }

  /** A gateway token for the chat, minted by the CLI (one at a time); this process keeps it, the page never sees it. */
  async gateway(): Promise<{ url: string; token: string } | undefined> {
    const answer = await this.call({ kind: 'gateway' });
    return answer.url && answer.token ? { url: answer.url, token: answer.token } : undefined;
  }

  /** Today's numbers on this computer, for the tray (signed in only). */
  async stats(): Promise<TrayStats | undefined> {
    const answer = await this.call({ kind: 'stats' });
    return typeof answer.requests === 'number' ? (answer as unknown as TrayStats) : undefined;
  }

  /** The local API key for apps, kept by the CLI; `rotate` replaces it (the old one stops working). */
  async apiKey(rotate = false): Promise<{ base_url: string; key: string } | undefined> {
    const answer = await this.call({ kind: 'apiKey', ...(rotate ? { rotate: true } : {}) });
    return typeof answer.key === 'string' && typeof answer.base_url === 'string'
      ? { base_url: answer.base_url, key: answer.key }
      : undefined;
  }

  /** Each free model's health on this computer (the CLI's `models health`). */
  async health(): Promise<unknown> {
    const answer = await this.call({ kind: 'health' });
    return answer.status === undefined ? answer : null;
  }

  /** One short request to a model from this computer. */
  async testModel(model: string, connection?: string): Promise<unknown> {
    return this.call({ kind: 'testModel', model, ...(connection ? { connection } : {}) });
  }

  /** This computer's analytics over a range, and whether its log keeps prompts. */
  async analytics(range: string): Promise<unknown> {
    return this.call({ kind: 'analytics', range });
  }

  /** The request log, filtered. */
  async logs(filter: Record<string, unknown>): Promise<unknown> {
    return this.call({ kind: 'logs', filter });
  }

  /** Keeps prompts in the request log, or stops and removes them. */
  async logPrompts(on: boolean): Promise<unknown> {
    return this.call({ kind: 'logPrompts', on });
  }

  /** Each coding tool: installed, connected (the Agents page). */
  async agents(): Promise<unknown> {
    return this.call({ kind: 'agents' });
  }

  /** Connects a tool, or undoes its setup, through the CLI on this computer. */
  async agent(action: 'connect' | 'undo', tool: string): Promise<unknown> {
    return this.call({ kind: action === 'connect' ? 'connectAgent' : 'undoAgent', tool });
  }

  /** The signed catalog the CLI keeps; the page checks its signature again itself. */
  async catalog(): Promise<{ body: string; signature: string } | undefined> {
    const answer = await this.call({ kind: 'catalog' });
    return typeof answer.body === 'string' && typeof answer.signature === 'string'
      ? { body: answer.body, signature: answer.signature }
      : undefined;
  }

  close(): void {
    this.child?.kill();
    this.child = undefined;
  }
}
