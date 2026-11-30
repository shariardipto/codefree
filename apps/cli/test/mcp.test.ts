// SPDX-License-Identifier: Apache-2.0
// MCP behind the gateway (ADR-027), end to end: a server added on one machine syncs to the other without machine
// paths; it runs on each machine only after that machine approves it, and a changed config stops it until it is
// approved again. MCP clients list and call tools through /mcp with a token that has the mcp scope. The server is a
// real process (test/support/echo-mcp.mjs).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalGateway, type LocalGateway } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { createWorld, PASSPHRASE } from './harness.js';

const world = createWorld();
const SCRIPT = fileURLToPath(new URL('support/echo-mcp.mjs', import.meta.url));
const logs = mkdtempSync(join(tmpdir(), 'codefree-mcp-'));
const gateways: LocalGateway[] = [];
afterAll(() => {
  for (const gateway of gateways) gateway.close();
  rmSync(logs, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  world.close();
});

type Device = ReturnType<typeof world.device>;
interface Reply {
  result?: { tools?: Array<{ name: string }> } & Record<string, unknown>;
  error?: { code: number; message: string };
}

/** A signed-in, unlocked machine whose environment can start `node` and knows where the script is. */
async function machine(webToken: string, name: string): Promise<Device> {
  const device = world.device({ webToken, interactive: false, stdin: `${PASSPHRASE}\n` });
  const env = device.services.env as Record<string, string | undefined>;
  for (const [key, value] of Object.entries(process.env)) if (!/^CODEFREE_/i.test(key)) env[key] = value;
  env.ECHO_MCP_SCRIPT = SCRIPT;
  env.ECHO_MCP_LOG = join(logs, `${name}.log`);
  expect(await device.run('login', '--name', name, '--passphrase-stdin', '--json')).toBe(ExitCode.ok);
  return device;
}

/** An MCP client's requests, through the gateway's handler as they'd arrive over HTTP. */
function client(gateway: LocalGateway, token: string) {
  let id = 0;
  return async (method: string, params: object = {}) => {
    const res = await gateway.handler(
      new Request(`http://127.0.0.1:${gateway.port}/mcp`, {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${gateway.port}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      }),
    );
    return { status: res.status, body: (await res.json()) as Reply };
  };
}

/** The message of the error a command just printed with --json. */
const errorMessage = (device: Device) => device.io.json<{ error: { message: string } }>().error.message;
const toolNames = async (call: ReturnType<typeof client>) =>
  ((await call('tools/list')).body.result?.tools ?? []).map((t) => t.name);
const started = (name: string) =>
  existsSync(join(logs, `${name}.log`))
    ? readFileSync(join(logs, `${name}.log`), 'utf8')
        .trim()
        .split('\n')
        .map((line) => line.trim())
    : [];

describe('MCP', () => {
  let a: Device;
  let b: Device;
  let callA: ReturnType<typeof client>;
  let callB: ReturnType<typeof client>;

  beforeAll(async () => {
    const webToken = await world.seedAccount('u-mcp', 'mcp@example.com');
    await world.createAccountVault('u-mcp', webToken);
    a = await machine(webToken, 'a');
    b = await machine(webToken, 'b');
    for (const [device, set] of [
      [a, (c: ReturnType<typeof client>) => (callA = c)],
      [b, (c: ReturnType<typeof client>) => (callB = c)],
    ] as const) {
      expect(await device.run('mcp', 'token', '--tool', 'test-client', '--json')).toBe(ExitCode.ok);
      const { token, url } = device.io.json<{ token: string; url: string }>();
      expect(url).toBe('http://127.0.0.1:4141/mcp');
      const gateway = await createLocalGateway(device.services);
      gateways.push(gateway);
      set(client(gateway, token));
    }
  });

  it('refuses configs with machine paths, and commands that aren’t on PATH', async () => {
    for (const args of [
      ['files', '--', 'npx', '-y', 'some-server', '/home/ada/projects'],
      ['files', '--', 'npx', 'some-server', '--root=C:\\Users\\ada'],
      ['files', '--', '/usr/local/bin/some-server'],
      ['codefree', '--', 'npx', 'x'],
      ['Bad_Name', '--', 'npx', 'x'],
    ]) {
      expect(await a.run('mcp', 'add', ...args, '--json'), args.join(' ')).toBe(ExitCode.usage);
    }
  });

  it('a server added on one machine runs there; an MCP client lists and calls its tools', async () => {
    expect(await a.run('mcp', 'add', 'echo', '--json', '--', 'node', '{env:ECHO_MCP_SCRIPT}')).toBe(
      ExitCode.ok,
    );
    expect(a.io.json()).toEqual({ name: 'echo', command: 'node {env:ECHO_MCP_SCRIPT}', state: 'approved' });
    expect(
      (await callA('initialize', { protocolVersion: '2025-06-18', capabilities: {} })).body.result,
    ).toMatchObject({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'codefree' },
    });
    expect(await toolNames(callA)).toEqual([
      'codefree.profiles',
      'codefree.models',
      'codefree.usage',
      'echo.echo',
    ]);
    expect(
      (await callA('tools/call', { name: 'echo.echo', arguments: { text: 'hello' } })).body.result,
    ).toEqual({
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(
      (await callA('tools/call', { name: 'codefree.profiles', arguments: {} })).body.result,
    ).toMatchObject({
      structuredContent: { profiles: [] },
    });
    expect(started('a')).toEqual(['started']);
  });

  it('on another machine it waits for approval, and doesn’t start until then', async () => {
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await b.run('mcp', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([
      { name: 'echo', command: 'node {env:ECHO_MCP_SCRIPT}', state: 'waiting for approval' },
    ]);
    expect(await toolNames(callB)).toEqual(['codefree.profiles', 'codefree.models', 'codefree.usage']);
    expect(
      (await callB('tools/call', { name: 'echo.echo', arguments: { text: 'hi' } })).body.error,
    ).toMatchObject({
      code: -32602,
    });
    expect(started('b')).toEqual([]);
    // Non-interactive approval needs --yes; then it runs.
    expect(await b.run('mcp', 'approve', 'echo', '--json')).toBe(ExitCode.usage);
    expect(await b.run('mcp', 'approve', 'echo', '--yes', '--json')).toBe(ExitCode.ok);
    expect(await toolNames(callB)).toContain('echo.echo');
    expect(started('b')).toEqual(['started']);
  });

  it('a changed config stops it everywhere else until it is approved again', async () => {
    await a.services.clock.sleep(1_000); // a later edit
    expect(
      await a.run('mcp', 'add', 'echo', '--json', '--', 'node', '{env:ECHO_MCP_SCRIPT}', '--shout'),
    ).toBe(ExitCode.ok);
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await b.run('mcp', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([
      { name: 'echo', command: 'node {env:ECHO_MCP_SCRIPT} --shout', state: 'changed since approval' },
    ]);
    expect(await toolNames(callB)).not.toContain('echo.echo');
    expect(started('b')).toEqual(['started']);
    expect(await b.run('mcp', 'approve', 'echo', '--yes', '--json')).toBe(ExitCode.ok);
    expect((await callB('tools/call', { name: 'echo.echo', arguments: { text: 'hi' } })).body.result).toEqual(
      {
        content: [{ type: 'text', text: 'HI' }],
      },
    );
    expect(started('b')).toEqual(['started', 'started --shout']);
    // A, where it was changed, runs the new config without asking.
    expect(
      (await callA('tools/call', { name: 'echo.echo', arguments: { text: 'hey' } })).body.result,
    ).toEqual({
      content: [{ type: 'text', text: 'HEY' }],
    });
  });

  it('needs a token with the mcp scope, and removing a server takes it off every machine', async () => {
    expect(await a.run('setup', 'generic', '--json')).toBe(ExitCode.ok);
    const { token } = a.io.json<{ token: string }>();
    const gateway = gateways[0] as LocalGateway;
    const refused = await client(gateway, token)('tools/list');
    expect(refused.status).toBe(403);

    await a.services.clock.sleep(1_000);
    expect(await a.run('mcp', 'remove', 'echo', '--json')).toBe(ExitCode.ok);
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await b.run('mcp', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([]);
    expect(await toolNames(callA)).not.toContain('echo.echo');
    expect(await toolNames(callB)).not.toContain('echo.echo');
  });

  it('adds a server from a registry manifest, asking only for what it needs (P4-02)', async () => {
    a.services.mcpManifests = [
      {
        id: 'echo-server',
        name: 'Echo',
        description: 'Says back what it gets.',
        homepage: 'https://example.com/echo',
        license: 'CC0-1.0',
        command: 'node',
        args: ['{env:ECHO_MCP_SCRIPT}'],
        user_args: { description: 'Add --shout to answer in capitals.' },
        env: [
          { name: 'ECHO_GREETING', description: 'A greeting.', required: true, secret: true },
          { name: 'ECHO_COLOR', description: 'Optional.' },
        ],
      },
    ];
    expect(await a.run('mcp', 'add', 'loud', '--from', 'nothing-here', '--json')).toBe(ExitCode.usage);
    expect(errorMessage(a)).toContain('Known: echo-server');
    // A required value it can't ask for here: refused, naming the flag to pass.
    expect(await a.run('mcp', 'add', 'loud', '--from', 'echo-server', '--json')).toBe(ExitCode.usage);
    expect(errorMessage(a)).toContain('--env ECHO_GREETING=');
    expect(
      await a.run(
        'mcp',
        'add',
        'loud',
        '--from',
        'echo-server',
        '--env',
        'ECHO_GREETING=hi',
        '--json',
        '--',
        '--shout',
      ),
    ).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual({
      name: 'loud',
      command: 'ECHO_GREETING=hi node {env:ECHO_MCP_SCRIPT} --shout',
      state: 'approved',
    });
    expect(
      (await callA('tools/call', { name: 'loud.echo', arguments: { text: 'hey' } })).body.result,
    ).toEqual({ content: [{ type: 'text', text: 'HEY' }] });
    // Another machine still approves it before it runs there.
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await b.run('mcp', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([
      {
        name: 'loud',
        command: 'ECHO_GREETING=hi node {env:ECHO_MCP_SCRIPT} --shout',
        state: 'waiting for approval',
      },
    ]);
    delete a.services.mcpManifests;
  });

  it('knows the registry’s MCP servers, and one that needs arguments says so', async () => {
    expect(await a.run('mcp', 'add', 'files', '--from', 'filesystem', '--json')).toBe(ExitCode.usage);
    expect(errorMessage(a)).toContain('The folders it may use');
  });
});
