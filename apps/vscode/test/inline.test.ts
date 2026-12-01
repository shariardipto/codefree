// SPDX-License-Identifier: Apache-2.0
// Inline completions (doc/07-clients.md, VS Code): the completer sends the text around the cursor to a model that
// fills in the middle, through the real `codefree serve --stdio` (`complete`), debounced, latest request only, and
// never for a secret file. The model is a fixture on loopback, added to the CLI as an Ollama server.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiServer, signInCli, startApiServer } from '../../web/test/api-server.js';
import {
  AFTER_CHARS,
  BEFORE_CHARS,
  type CompleteCall,
  InlineCompleter,
  type Serve,
  startServe,
  trimOverlap,
} from '../src/index.js';

const doc = (text: string, path = 'src/add.py') => ({ path, text, offset: text.indexOf('|') });
/** `|` marks the cursor. */
const code = 'def add(a, b):\n    return |\n\nprint(add(1, 2))\n';
const at = (text: string) => ({ ...doc(text.replace('|', '')), offset: text.indexOf('|') });

describe('the completer', () => {
  function recorder(answer = 'a + b') {
    const calls: Array<Parameters<CompleteCall>[0]> = [];
    const call: CompleteCall = async (params) => {
      calls.push(params);
      return { text: answer };
    };
    return { calls, call };
  }

  it('sends the text around the cursor and returns the completion', async () => {
    const { calls, call } = recorder();
    const completer = new InlineCompleter({ call, model: () => 'ollama/coder', debounceMs: 0 });
    expect(await completer.complete(at(code))).toBe('a + b');
    expect(calls).toEqual([
      {
        model: 'ollama/coder',
        prompt: 'def add(a, b):\n    return ',
        suffix: '\n\nprint(add(1, 2))\n',
        maxTokens: 128,
        stop: ['\n\n\n'],
      },
    ]);
  });

  it('sends nothing for a secret file, without a model, or with nothing before the cursor', async () => {
    const { calls, call } = recorder();
    const completer = new InlineCompleter({ call, model: () => 'ollama/coder', debounceMs: 0 });
    for (const path of ['.env', 'deploy/.env.production', 'keys/server.pem'])
      expect(await completer.complete({ ...at('SECRET=|'), path })).toBeUndefined();
    expect(await completer.complete(at('   |'))).toBeUndefined();
    expect(
      await new InlineCompleter({ call, model: () => ' ', debounceMs: 0 }).complete(at(code)),
    ).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('waits for typing to pause, and answers only the latest request', async () => {
    const { calls, call } = recorder();
    const completer = new InlineCompleter({ call, model: () => 'ollama/coder', debounceMs: 30 });
    const typed = await Promise.all([
      completer.complete(at('def a|')),
      completer.complete(at('def ad|')),
      completer.complete(at('def add|')),
    ]);
    expect(typed).toEqual([undefined, undefined, 'a + b']);
    expect(calls.map((c) => c.prompt)).toEqual(['def add']);
    const abort = new AbortController();
    const cancelled = completer.complete(at(code), abort.signal);
    abort.abort();
    expect(await cancelled).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('sends a window around the cursor, and drops what only repeats the text after it', async () => {
    const { calls, call } = recorder('x)\nprint(');
    const completer = new InlineCompleter({ call, model: () => 'm', debounceMs: 0 });
    const long = `${'a'.repeat(BEFORE_CHARS + 50)}|${'b'.repeat(AFTER_CHARS + 50)}`;
    await completer.complete(at(long));
    expect(calls[0]?.prompt).toHaveLength(BEFORE_CHARS);
    expect(calls[0]?.suffix).toHaveLength(AFTER_CHARS);
    expect(trimOverlap('x)\nprint(', ')\nprint(add(1, 2))')).toBe('x');
    expect(trimOverlap('a + b', '\n\nprint')).toBe('a + b');
  });
});

// The real path: VS Code → serve --stdio → the CLI's gateway → /v1/completions on a model that fills in the middle.
const CLI_DIR = fileURLToPath(new URL('../../cli/', import.meta.url));
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const BUN = ['-y', 'bun@1.4.5', 'src/main.ts'];
const home = mkdtempSync(join(tmpdir(), 'codefree-inline-home-'));
const env: Record<string, string | undefined> = { ...process.env, CODEFREE_HOME: home, CI: 'true' };
let api: ApiServer;
const asked: Array<{ path: string; body: Record<string, unknown> }> = [];
let model: Server;
let serve: Serve;

async function codefree(args: string[]) {
  const child = spawn(NPX, [...BUN, ...args], { cwd: CLI_DIR, env, shell: process.platform === 'win32' });
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8');
  });
  child.stdin.end();
  expect(await new Promise((resolve) => child.on('close', resolve)), out).toBe(0);
}

beforeAll(async () => {
  // Every client needs an account (ADR-049): the CLI signs in to a real API on this computer first.
  api = await startApiServer();
  await signInCli(api, env, 'vscode-inline');
  // A local server that fills in the middle on /v1/completions (the `suffix` style).
  model = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      : {};
    asked.push({ path: req.url ?? '', body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        model: 'coder',
        choices: [{ index: 0, text: 'a + b', finish_reason: 'stop' }],
        usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 },
      }),
    );
  });
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  await codefree([
    'providers',
    'add',
    'ollama',
    '--base-url',
    base,
    '--model',
    'coder',
    '--no-test',
    '--json',
  ]);
  serve = startServe(NPX, { args: BUN, cwd: CLI_DIR, env });
}, 240_000);

afterAll(async () => {
  api?.close();
  await serve?.stop();
  model?.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('through codefree serve --stdio', () => {
  it('fills in the middle at the cursor, and sends nothing for a secret file', async () => {
    const completer = new InlineCompleter({
      call: (params) => serve.engine.call<{ text: string }>('complete', params),
      model: () => 'ollama/coder',
      debounceMs: 0,
    });
    expect(await completer.complete(at(code)), serve.stderr()).toBe('a + b');
    expect(asked).toEqual([
      {
        path: '/v1/completions',
        body: expect.objectContaining({
          model: 'coder',
          prompt: 'def add(a, b):\n    return ',
          suffix: '\n\nprint(add(1, 2))\n',
          max_tokens: 128,
        }),
      },
    ]);
    expect(await completer.complete({ ...at('TOKEN=|'), path: '.env' })).toBeUndefined();
    expect(asked).toHaveLength(1);
  }, 120_000);

  it('says why when the model can’t fill in the middle', async () => {
    await expect(serve.engine.call('complete', { model: 'nope/none', prompt: 'x' })).rejects.toThrow(
      /nope\/none|not/i,
    );
    await expect(serve.engine.call('complete', { prompt: 'x' })).rejects.toThrow(/Pick a model/);
  }, 60_000);
});
