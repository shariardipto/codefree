// SPDX-License-Identifier: Apache-2.0
// Gate C from VS Code (doc/11-roadmap.md; e2e/gate-c runs these). The panel's agent drives the real CLI through
// `codefree serve --stdio`; the CLI's gateway calls a scripted model served on this machine (the Gate C fixture,
// added as a local custom endpoint with a pinned profile), so no live provider is involved (AGENTS.md).
// C3 runs the AgentEngine contract through the extension's own client (startServe's RpcEngine) against that CLI,
// with the scripted model swapped for each case.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentEvent } from '@codefree/agent';
import { agentEngineContract, type Script, scriptedModel } from '@codefree/agent/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiServer, signInCli, startApiServer } from '../../web/test/api-server.js';
import { AgentController, type AgentState, type Serve, startServe } from '../src/index.js';

const GATE_C = fileURLToPath(new URL('../../../e2e/gate-c/', import.meta.url));
const CLI_DIR = fileURLToPath(new URL('../../cli/', import.meta.url));
const script = JSON.parse(readFileSync(join(GATE_C, 'fixtures/fix-cart.json'), 'utf8')) as Script;
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const BUN = ['-y', 'bun@1.4.5', 'src/main.ts'];

const home = mkdtempSync(join(tmpdir(), 'codefree-vscode-home-'));
const repo = mkdtempSync(join(tmpdir(), 'codefree-vscode-repo-'));
const env: Record<string, string | undefined> = { ...process.env, CODEFREE_HOME: home, CI: 'true' };
let api: ApiServer;
/** The model behind the local provider: the Gate C fixture, then each C3 case's turns. */
let model = scriptedModel(script);
let provider: Server;
const workspaces: string[] = [];
let serve: Serve;

/** `codefree <args>` from source, in the test's own home folder. Async: the scripted model answers in this process. */
async function codefree(args: string[], input = '') {
  const child = spawn(NPX, [...BUN, ...args], {
    cwd: CLI_DIR,
    env,
    shell: process.platform === 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8');
  });
  child.stdin.end(input);
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  expect(
    code,
    `codefree ${args.join(' ')}
${out}`,
  ).toBe(0);
  return out;
}

const testsPass = () => spawnSync(process.execPath, ['--test'], { cwd: repo, encoding: 'utf8' }).status === 0;

beforeAll(async () => {
  // Every client needs an account (ADR-049): the CLI signs in to a real API on this computer first.
  api = await startApiServer();
  await signInCli(api, env, 'vscode-gate-c');
  // The scripted model, as an OpenAI-compatible server on loopback.
  provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const response = await model.fetch(`http://127.0.0.1${req.url ?? '/'}`, {
      method: req.method ?? 'GET',
      headers: { 'content-type': 'application/json' },
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
  await codefree(
    [
      'providers',
      'add',
      'custom',
      '--base-url',
      base,
      '--local',
      '--model',
      script.model,
      '--key-stdin',
      '--json',
    ],
    'local-test-key\n',
  );
  await codefree(['profiles', 'add', 'coding', '--model', script.model, '--json']);
  cpSync(join(GATE_C, 'sample-repo'), repo, { recursive: true });
  serve = startServe(NPX, { args: BUN, cwd: CLI_DIR, env });
}, 240_000);

afterAll(async () => {
  api?.close();
  await serve?.stop();
  provider?.close();
  // Windows may hold the CLI's files for a moment after it exits.
  for (const dir of [home, repo, ...workspaces])
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('Gate C', () => {
  const events: AgentEvent[] = [];
  const states: AgentState[] = [];
  const original = () => readFileSync(join(GATE_C, 'sample-repo/src/cart.js'));
  let agent: AgentController;

  it('C1.2 VS Code: the same task succeeds from the extension', async () => {
    expect(testsPass()).toBe(false);
    agent = new AgentController(serve.engine, {
      workspace: repo,
      view: {
        // The panel's buttons: the user allows the edit and the test run.
        event: (event) => {
          events.push(event);
          if (event.type === 'permission') void agent.respond(event.id, 'allow');
        },
        state: (state) => states.push(state),
      },
    });
    expect(await agent.send(script.task), serve.stderr()).toBe('completed');
    expect(
      events.filter((e) => e.type === 'permission').map((e) => e.type === 'permission' && e.request.kind),
    ).toEqual(['edit', 'command']);
    expect(testsPass()).toBe(true);
    expect(model.turnsPlayed()).toBe(script.turns.length);
  }, 180_000);

  it('C2 VS Code shows the diff, and Undo all restores the files', async () => {
    // The review lists the file; the diff's left side is the text from before.
    expect(states.at(-1)).toMatchObject({
      running: false,
      changes: [{ path: 'src/cart.js', change: 'modified' }],
    });
    expect(agent.original('src/cart.js')).toBe(original().toString('utf8'));
    const permission = events.find((e) => e.type === 'permission' && e.request.kind === 'edit');
    expect(permission?.type === 'permission' && permission.request.diff).toContain(
      '+  return Math.round(sum * (1 - discountPercent / 100));',
    );

    expect(await agent.undoAll()).toEqual(['src/cart.js']);
    expect(readFileSync(join(repo, 'src/cart.js'))).toEqual(original());
    expect(agent.state().changes).toEqual([]);
    expect(testsPass()).toBe(false);
  }, 60_000);
});

// C3: the contract the CLI's own tests run (apps/cli/test/agent-commands.test.ts), here through the extension's client.
agentEngineContract(
  'C3 VS Code: the extension’s engine over codefree serve --stdio',
  async ({ files, turns }) => {
    model = scriptedModel({ task: 'contract', model: script.model, turns });
    const dir = mkdtempSync(join(tmpdir(), 'codefree-vscode-c3-'));
    workspaces.push(dir);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    return {
      engine: serve.engine,
      workspace: dir,
      files: async () =>
        Object.fromEntries(
          readdirSync(dir, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry): [string, string] => {
              const full = join(entry.parentPath, entry.name);
              return [full.slice(dir.length + 1).replace(/\\/g, '/'), readFileSync(full, 'utf8')];
            })
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        ),
    };
  },
);
