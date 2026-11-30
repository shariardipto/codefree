// SPDX-License-Identifier: Apache-2.0
// The agent commands (doc/07-clients.md): `run` headless with JSON lines and permissions from flags, `code` asking in
// the terminal with Undo all at the end, and `serve --stdio` passing the AgentEngine contract over a line pipe. The
// model is scripted behind Groq, so every request goes through the local gateway as it would for real.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { RpcEngine } from '@codefree/agent';
import {
  AcpTestClient,
  agentEngineContract,
  type Script,
  type ScriptedTurn,
  scriptedModel,
} from '@codefree/agent/testing';
import { clientSchema as c } from '@codefree/db/client';
import { afterAll, describe, expect, it } from 'vitest';
import { openWorkspace } from '../src/agent/workspace.js';
import { ExitCode } from '../src/index.js';
import { readLines } from '../src/io.js';
import { API, createWorld, GROQ_KEY, PASSPHRASE } from './harness.js';

const world = createWorld();
const dirs: string[] = [];
const pipes: PassThrough[] = [];
afterAll(() => {
  for (const pipe of pipes) pipe.end();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  world.close();
});

const GATE_C = fileURLToPath(new URL('../../../e2e/gate-c/', import.meta.url));
const script = JSON.parse(readFileSync(join(GATE_C, 'fixtures/fix-cart.json'), 'utf8')) as Script;
const testsPass = async (dir: string) =>
  (await (await openWorkspace(dir)).exec('node --test', { timeoutMs: 60_000 })).code === 0;

function folder(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'codefree-agent-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

function sampleRepo(): string {
  const dir = folder();
  cpSync(join(GATE_C, 'sample-repo'), dir, { recursive: true });
  return dir;
}

/** A machine in local mode with a Groq key and a pinned `coding` profile, whose model plays `turns`. */
async function machine(turns: ScriptedTurn[], options: { answers?: string[]; interactive?: boolean } = {}) {
  const model = scriptedModel({ task: '', model: 'qwen-coder', turns });
  const device = world.device({
    model: model.fetch,
    interactive: options.interactive ?? false,
    ...(options.answers ? { answers: options.answers } : {}),
    stdin: `${GROQ_KEY}\n`,
  });
  expect(await device.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
  expect(await device.run('profiles', 'add', 'coding', '--model', 'qwen-coder', '--json')).toBe(ExitCode.ok);
  device.io.stdin = '';
  device.io.stdout.length = 0;
  return { device, model };
}

const lines = (out: string[]) => out.map((l) => JSON.parse(l) as { type: string } & Record<string, unknown>);

describe('codefree run', () => {
  it('fixes the sample repo with --json, answering permissions from flags, and keeps the session', async () => {
    const repo = sampleRepo();
    const { device, model } = await machine(script.turns);
    const code = await device.run(
      'run',
      script.task,
      '--cwd',
      repo,
      '--allow-edits',
      '--allow-commands',
      'safe',
      '--json',
    );
    const out = lines(device.io.stdout);
    expect(code, JSON.stringify(out.at(-1))).toBe(ExitCode.ok);
    expect(out[0]).toMatchObject({ type: 'session', session: { mode: 'ask', model: 'codefree/coding' } });
    expect(out.filter((l) => l.type === 'answer').map((l) => l.decision)).toEqual(['allow', 'allow']);
    expect(out.at(-1)).toEqual({ type: 'done', reason: 'completed' });
    expect(await testsPass(repo)).toBe(true);
    // Every model call went through the gateway to the provider, with the tools.
    expect(model.requests).toHaveLength(script.turns.length);
    expect(model.requests[0]?.body.tools).toHaveLength(6);

    const db = device.db;
    const [session] = await db.select().from(c.agentSession);
    expect(session).toMatchObject({ state: 'done', workspace: repo });
    const events = await db.select().from(c.agentEvent);
    expect(events.map((e) => e.event)).toEqual(
      out.filter((l) => l.type !== 'session' && l.type !== 'answer'),
    );
  }, 120_000);

  it('denies what the flags do not allow, and says so', async () => {
    const repo = sampleRepo();
    const before = readFileSync(join(repo, 'src/cart.js'), 'utf8');
    const { device } = await machine(script.turns);
    expect(await device.run('run', script.task, '--cwd', repo)).toBe(ExitCode.ok);
    expect(device.io.stdout).toEqual(
      expect.arrayContaining([
        '> edit_file src/cart.js',
        '  denied (--allow-edits allows it)',
        '> run_command node --test',
        '  denied (--allow-commands allows it)',
      ]),
    );
    expect(readFileSync(join(repo, 'src/cart.js'), 'utf8')).toBe(before);
  }, 120_000);

  it('needs a task, a profile and a folder; `code` needs a terminal', async () => {
    const bare = world.device({ interactive: false });
    expect(await bare.run('run', 'fix it', '--cwd', folder(), '--json')).toBe(ExitCode.usage);
    expect(bare.io.json()).toMatchObject({
      error: { code: 'usage', message: expect.stringMatching(/No profiles/) },
    });
    const { device } = await machine([]);
    expect(await device.run('run', '--cwd', folder(), '--json')).toBe(ExitCode.usage);
    expect(await device.run('run', 'fix it', '--cwd', join(folder(), 'missing'), '--json')).toBe(
      ExitCode.usage,
    );
    expect(await device.run('run', 'fix it', '--cwd', folder(), '--mode', 'yolo', '--json')).toBe(
      ExitCode.usage,
    );
    expect(await device.run('code', 'fix it', '--cwd', folder())).toBe(ExitCode.usage);
  });
});

describe('codefree code', () => {
  it('asks before the edit and the command, then offers Undo all', async () => {
    const repo = sampleRepo();
    const original = readFileSync(join(repo, 'src/cart.js'));
    const { device } = await machine(script.turns, { interactive: true, answers: ['y', 'a', '', 'u'] });
    expect(await device.run('code', script.task, '--cwd', repo)).toBe(ExitCode.ok);
    expect(device.io.asked).toEqual([
      'Allow this edit? [y]es / [a]lways this session / [n]o: ',
      'Allow this command? [y]es / [a]lways this session / [n]o: ',
      'Task: ',
      'Keep the changes? [Y]es / [u]ndo all: ',
    ]);
    const out = device.io.stdout.join('\n');
    expect(out).toContain('+  return Math.round(sum * (1 - discountPercent / 100));');
    expect(out).toContain('  (exit code 0)');
    expect(out).toContain('Put back 1 file: src/cart.js');
    expect(readFileSync(join(repo, 'src/cart.js'))).toEqual(original);
  }, 120_000);
});

// The contract, through the real command: JSON-RPC lines over a pipe to `codefree serve --stdio`.
agentEngineContract('codefree serve --stdio', async ({ files, turns }) => {
  const dir = folder(files);
  const { device } = await machine(turns);
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  pipes.push(toServer);
  device.services.stdio = {
    lines: readLines(toServer),
    write: (text) => fromServer.write(text),
  };
  void device.run('serve', '--stdio').finally(() => fromServer.end());
  const engine = new RpcEngine({
    send: (message) => toServer.write(`${message}\n`),
    messages: readLines(fromServer),
  });
  return {
    engine,
    workspace: dir,
    files: async () => {
      const ws = await openWorkspace(dir);
      const out: Record<string, string> = {};
      for (const path of await ws.list()) out[path] = (await ws.readText(path)) ?? '';
      return out;
    },
  };
});

it('serve --stdio needs --stdio', async () => {
  const { device } = await machine([]);
  expect(await device.run('serve', '--json')).toBe(ExitCode.usage);
});

describe('codefree acp', () => {
  it('makes no call to the API, even signed in: only the model, through the local gateway', async () => {
    const webToken = await world.seedAccount('u-acp', 'acp@example.com');
    await world.createAccountVault('u-acp', webToken);
    const model = scriptedModel({ task: '', model: 'qwen-coder', turns: script.turns });
    const device = world.device({
      model: model.fetch,
      webToken,
      answers: [PASSPHRASE],
      stdin: `${GROQ_KEY}\n`,
    });
    expect(await device.run('login', '--json')).toBe(ExitCode.ok);
    expect(await device.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    expect(await device.run('profiles', 'add', 'coding', '--model', 'qwen-coder', '--json')).toBe(
      ExitCode.ok,
    );
    const hosted: string[] = [];
    const fetchFn = device.services.fetch;
    device.services.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url.startsWith(API)) hosted.push(`${request.method} ${new URL(request.url).pathname}`);
      return fetchFn(request);
    }) as typeof fetch;

    const repo = sampleRepo();
    const toServer = new PassThrough();
    const fromServer = new PassThrough();
    pipes.push(toServer);
    device.services.stdio = { lines: readLines(toServer), write: (text) => fromServer.write(text) };
    const done = device.run('acp').finally(() => fromServer.end());
    const editor = new AcpTestClient({
      send: (message) => toServer.write(`${message}\n`),
      messages: readLines(fromServer),
    });
    await editor.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await editor.request<{ sessionId: string }>('session/new', {
      cwd: repo,
      mcpServers: [],
    });
    expect(
      await editor.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: script.task }] }),
    ).toEqual({ stopReason: 'end_turn' });
    toServer.end();
    await done;
    expect(await testsPass(repo)).toBe(true);
    expect(hosted).toEqual([]);
  }, 120_000);

  it('fixes the sample repo as an editor drives it, asking the editor before the edit and the test run', async () => {
    const repo = sampleRepo();
    const { device } = await machine(script.turns);
    const toServer = new PassThrough();
    const fromServer = new PassThrough();
    pipes.push(toServer);
    device.services.stdio = { lines: readLines(toServer), write: (text) => fromServer.write(text) };
    void device.run('acp').finally(() => fromServer.end());
    const editor = new AcpTestClient({
      send: (message) => toServer.write(`${message}\n`),
      messages: readLines(fromServer),
    });
    expect(await editor.request('initialize', { protocolVersion: 1, clientCapabilities: {} })).toMatchObject({
      protocolVersion: 1,
      agentInfo: { name: 'codefree' },
    });
    const { sessionId } = await editor.request<{ sessionId: string }>('session/new', {
      cwd: repo,
      mcpServers: [],
    });
    expect(
      await editor.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: script.task }] }),
    ).toEqual({ stopReason: 'end_turn' });
    expect(editor.permissions.map((p) => p.toolCall.kind)).toEqual(['edit', 'execute']);
    expect(await testsPass(repo)).toBe(true);
  }, 120_000);
});
