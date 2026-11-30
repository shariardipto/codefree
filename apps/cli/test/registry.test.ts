// SPDX-License-Identifier: Apache-2.0
// Plugins (ADR-038, P4-03): manifests added on a device with `codefree registry add`. Each kind works where it
// belongs; a manifest that fails its schema or takes a known id is refused with the reason; a local tool's config
// file and command run only after this device approves them, and again after the manifest changes.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientSchema as c } from '@codefree/db/client';
import { afterAll, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/index.js';
import { API, createWorld, PASSPHRASE } from './harness.js';

const world = createWorld();
const folder = mkdtempSync(join(tmpdir(), 'codefree-manifests-'));
afterAll(() => {
  world.close();
  rmSync(folder, { recursive: true, force: true });
});

type Device = ReturnType<typeof world.device>;
const file = (name: string, text: string) => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};
const errorOf = (d: Device) => d.io.json<{ error: { message: string } }>().error.message;

const LLM_KEY = 'llm-test-key';
const PROVIDER = `# A provider that wants its key in a header of its own.
id: my-llm
name: My LLM
protocol: openai-chat
base_url: https://llm.example.com/v1
auth: { type: header, name: x-api-key }
discovery: { type: openai-models }
status: unverified
`;
const TOOL = (path: string) => `id: my-tool
name: My Tool
protocol: openai-chat
base_url: v1
config:
  kind: json
  path: ${path}
  set:
    baseUrl: "{base_url}"
    apiKey: "{token}"
launch:
  command: my-tool
  env:
    MY_TOOL_KEY: "{token}"
`;
const MCP = `id: my-mcp
name: My MCP
description: A server for the test.
homepage: https://example.com/my-mcp
license: MIT
command: node
args: ["{env:MY_MCP_SCRIPT}"]
`;

/** A device whose provider calls to llm.example.com are answered here, and recorded. */
function device(options: { interactive?: boolean; answers?: string[] } = {}) {
  const d = world.device({ interactive: options.interactive ?? false, answers: options.answers ?? [] });
  const calls: Request[] = [];
  const fetchFn = d.services.fetch;
  d.services.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname !== 'llm.example.com') return fetchFn(request);
    calls.push(request.clone());
    if (request.headers.get('x-api-key') !== LLM_KEY)
      return Response.json({ error: { message: 'bad key' } }, { status: 401 });
    if (url.pathname === '/v1/models') return Response.json({ data: [{ id: 'llm-1' }] });
    return Response.json({
      id: 'c1',
      object: 'chat.completion',
      created: 1,
      model: 'llm-1',
      choices: [
        { index: 0, message: { role: 'assistant', content: 'hello from my llm' }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 3, total_tokens: 4 },
    });
  }) as typeof fetch;
  return { d, calls };
}

describe('codefree registry', () => {
  it('a provider added on this device routes with its own auth, and syncs as a URL', async () => {
    const { d, calls } = device();
    expect(await d.run('registry', 'add', file('my-llm.yaml', PROVIDER), '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual({ id: 'my-llm', kind: 'provider', name: 'My LLM', replaced: false });
    d.io.stdin = `${LLM_KEY}\n`;
    expect(await d.run('providers', 'add', 'my-llm', '--key-stdin', '--json')).toBe(ExitCode.ok);
    const [connection] = await d.db.select().from(c.connection);
    // Other devices don't have the manifest: the URL lets them use it as an OpenAI-compatible endpoint.
    expect(connection).toMatchObject({ providerId: 'my-llm', baseUrl: 'https://llm.example.com/v1' });
    expect(await d.run('profiles', 'add', 'mine', '--model', 'llm-1', '--json')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'hi', '--model', 'codefree/mine', '--json')).toBe(ExitCode.ok);
    expect(JSON.stringify(d.io.json())).toContain('hello from my llm');
    const chat = calls.find((r) => r.url.endsWith('/chat/completions'));
    expect(chat?.url).toBe('https://llm.example.com/v1/chat/completions');
    expect(chat?.headers.get('x-api-key')).toBe(LLM_KEY);
    expect(chat?.headers.get('authorization')).toBeNull();
    expect(await d.run('registry', 'list', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual([{ id: 'my-llm', kind: 'provider', name: 'My LLM', ok: true }]);
  });

  it('refuses a manifest that fails its schema, takes a known id, or reaches outside its bounds', async () => {
    const { d } = device();
    const refused = async (name: string, text: string, reason: string) => {
      expect(await d.run('registry', 'add', file(name, text), '--json'), name).toBe(ExitCode.usage);
      expect(errorOf(d), name).toContain(reason);
    };
    await refused('groq.yaml', PROVIDER.replace('id: my-llm', 'id: groq'), 'Codefree already knows');
    await refused('fs.yaml', MCP.replace('id: my-mcp', 'id: filesystem'), 'Codefree already knows');
    await refused(
      'aider.yaml',
      TOOL('~/.x.json').replace('id: my-tool', 'id: aider'),
      'Codefree already knows',
    );
    await refused('nodisc.yaml', PROVIDER.replace('discovery: { type: openai-models }\n', ''), 'discovery');
    await refused(
      'http.yaml',
      PROVIDER.replace('https://llm.example.com', 'http://llm.example.com'),
      'http:// is only',
    );
    await refused('etc.yaml', TOOL('/etc/profile'), 'inside your home folder');
    await refused('up.yaml', TOOL('~/../other/.profile'), 'inside your home folder');
    await refused(
      'path-cmd.yaml',
      TOOL('~/.x.json').replace('command: my-tool', 'command: /bin/sh'),
      'on PATH',
    );
    await refused(
      'mcp-path.yaml',
      MCP.replace('{env:MY_MCP_SCRIPT}', '/home/ada/server.js'),
      'path on this machine',
    );
    await refused('what.yaml', 'id: what\nname: What\n', "Can't tell what this manifest is");
    await refused('list.yaml', '- a\n- b\n', 'no manifest');
    expect(await d.run('registry', 'add', join(folder, 'missing.yaml'), '--json')).toBe(ExitCode.usage);
    expect(await d.run('registry', 'list', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual([]);
  });

  it('a tool added here writes its config and runs only once this device approves, and again after a change', async () => {
    const { d } = device();
    expect(
      await d.run('registry', 'add', file('my-tool.yaml', TOOL('~/.my-tool/config.json')), '--json'),
    ).toBe(ExitCode.ok);
    const config = join(d.home, '.my-tool', 'config.json');
    // Where it can't ask, it says how to approve, and writes nothing.
    expect(await d.run('setup', 'my-tool', '--json')).toBe(ExitCode.usage);
    expect(errorOf(d)).toContain('pass --yes');
    expect(existsSync(config)).toBe(false);
    expect(await d.run('setup', 'my-tool', '--yes', '--json')).toBe(ExitCode.ok);
    expect(JSON.parse(readFileSync(config, 'utf8'))).toMatchObject({ baseUrl: 'http://127.0.0.1:4141/v1' });
    // Approved: no question the next time.
    expect(await d.run('setup', 'my-tool', '--json')).toBe(ExitCode.ok);
    // A changed manifest asks again, for setup and for launch.
    expect(
      await d.run('registry', 'add', file('my-tool-2.yaml', TOOL('~/.my-tool/other.json')), '--json'),
    ).toBe(ExitCode.ok);
    expect(d.io.json()).toMatchObject({ id: 'my-tool', replaced: true });
    expect(await d.run('setup', 'my-tool', '--json')).toBe(ExitCode.usage);
    expect(await d.run('launch', 'my-tool', '--json')).toBe(ExitCode.usage);
    expect(errorOf(d)).toContain('pass --yes');
    expect(d.launched).toEqual([]);
  });

  it('shows what it will write and run before asking, and a no writes nothing', async () => {
    const { d } = device({ interactive: true, answers: ['n'] });
    expect(
      await d.run('registry', 'add', file('my-tool-3.yaml', TOOL('~/.my-tool/config.json')), '--json'),
    ).toBe(ExitCode.ok);
    expect(await d.run('setup', 'my-tool', '--json')).toBe(ExitCode.error);
    const shown = d.io.stderr.join('\n');
    expect(shown).toContain('a tool you added on this device');
    expect(shown).toContain('setup writes: ~/.my-tool/config.json');
    expect(shown).toContain('launch runs:  MY_TOOL_KEY={token} my-tool');
    expect(d.io.asked.at(-1)).toContain('Allow it?');
    expect(existsSync(join(d.home, '.my-tool', 'config.json'))).toBe(false);
  });

  it('an MCP server added here fills in mcp add --from, and removing it takes it away', async () => {
    const { d } = device();
    expect(await d.run('registry', 'add', file('my-mcp.yaml', MCP), '--json')).toBe(ExitCode.ok);
    expect(await d.run('mcp', 'add', 'mine', '--from', 'my-mcp', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual({ name: 'mine', command: 'node {env:MY_MCP_SCRIPT}', state: 'approved' });
    expect(await d.run('registry', 'remove', 'my-mcp', '--json')).toBe(ExitCode.ok);
    expect(await d.run('mcp', 'add', 'again', '--from', 'my-mcp', '--json')).toBe(ExitCode.usage);
    expect(await d.run('registry', 'remove', 'my-mcp', '--json')).toBe(ExitCode.usage);
  });

  it('doctor reports a manifest that no longer passes its schema, and it is left out', async () => {
    const { d } = device();
    await d.db
      .insert(c.localManifest)
      .values({ kind: 'tool', id: 'stale', data: { id: 'stale', name: 'Stale' }, addedAt: 1 });
    await d.run('doctor', '--json');
    const { checks } = d.io.json<{ checks: Array<{ check: string; ok: boolean; detail: string }> }>();
    const manifests = checks.find((check) => check.check === 'manifests');
    expect(manifests?.ok).toBe(false);
    expect(manifests?.detail).toContain('stale (tool)');
    expect(await d.run('setup', 'stale', '--json')).toBe(ExitCode.usage);
  });

  it('makes no call to the API, even signed in: manifests stay on this device (Gate E4)', async () => {
    const webToken = await world.seedAccount('u-manifests', 'manifests@example.com');
    await world.createAccountVault('u-manifests', webToken);
    const d = world.device({ webToken, answers: [PASSPHRASE] });
    expect(await d.run('login', '--json')).toBe(ExitCode.ok);
    const hosted: string[] = [];
    const fetchFn = d.services.fetch;
    d.services.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url.startsWith(API)) hosted.push(`${request.method} ${new URL(request.url).pathname}`);
      return fetchFn(request);
    }) as typeof fetch;
    for (const [name, text] of [
      ['hosted-llm.yaml', PROVIDER],
      ['hosted-tool.yaml', TOOL('~/.my-tool/config.json')],
      ['hosted-mcp.yaml', MCP],
    ] as const)
      expect(await d.run('registry', 'add', file(name, text), '--json'), name).toBe(ExitCode.ok);
    expect(await d.run('registry', 'list', '--json')).toBe(ExitCode.ok);
    expect(d.io.json<unknown[]>()).toHaveLength(3);
    expect(await d.run('registry', 'remove', 'my-tool', '--json')).toBe(ExitCode.ok);
    expect(hosted).toEqual([]);
  });
});
