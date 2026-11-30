// SPDX-License-Identifier: Apache-2.0
// Gate B, end to end on the CLI side (doc/11-roadmap.md; e2e/gate-b runs these). Keys are added the way the web
// app adds them (the shared item format, pushed with the web session); two machines sign in, unlock and set up
// Claude Code and Codex; both tools complete a request through the local gateway with no key re-entry. A key added
// on one machine reaches the other's running gateway over the live socket within 10 s, and with the API down both
// machines keep serving and catch up after it comes back. Providers are the recorded fixture (AGENTS.md).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importVaultKey } from '@codefree/crypto';
import { encryptItemData, type ItemKeys, keyHint } from '@codefree/sync';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalGateway, type LocalGateway } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { type LiveSync, startLiveSync } from '../src/live.js';
import { API, createWorld, GROQ_KEY, PASSPHRASE } from './harness.js';

const world = createWorld({ live: true });
const lives: LiveSync[] = [];
afterAll(() => {
  for (const live of lives) live.stop();
  world.close();
});

type Device = ReturnType<typeof world.device>;
/** A tool's request as it reaches the gateway's HTTP server, which always carries a Host header. */
const toGateway = (url: string, init: { headers: Record<string, string>; body: string }) =>
  new Request(url, {
    method: 'POST',
    headers: { host: new URL(url).host, ...init.headers },
    body: init.body,
  });

/** What the web app does after vault setup: items in the shared format, encrypted here, pushed with its session. */
async function addFromWeb(webToken: string, keys: ItemKeys) {
  const connectionId = crypto.randomUUID();
  const credentialId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
  const now = Date.now();
  const items = [
    {
      item_id: connectionId,
      updated_at: now,
      deleted: false,
      ciphertext: await encryptItemData(keys, connectionId, 'connection', {
        provider: 'groq',
        label: 'Groq',
        models: [{ id: 'qwen-coder', context_window: 131_072, tools: true }],
      }),
    },
    {
      item_id: credentialId,
      updated_at: now,
      deleted: false,
      ciphertext: await encryptItemData(keys, credentialId, 'credential', {
        connection_id: connectionId,
        secret: GROQ_KEY,
        hint: keyHint(GROQ_KEY),
      }),
    },
    {
      item_id: profileId,
      updated_at: now,
      deleted: false,
      ciphertext: await encryptItemData(keys, profileId, 'profile', {
        name: 'coding',
        mode: 'pinned',
        models: [{ model: 'qwen-coder', connection_id: connectionId }],
      }),
    },
  ];
  const res = await world.fetch(`${API}/api/v1/sync/push`, {
    method: 'POST',
    headers: { authorization: `Bearer ${webToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  expect(res.status).toBe(200);
}

/** Claude Code's request, built from the settings `setup claude-code` wrote. */
async function claudeCodeAsks(device: Device, gateway: LocalGateway, model?: string) {
  const { env } = JSON.parse(readFileSync(join(device.home, '.claude', 'settings.json'), 'utf8')) as {
    env: Record<string, string>;
  };
  const res = await gateway.handler(
    toGateway(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      headers: {
        authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: model ?? env.ANTHROPIC_MODEL,
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hello from claude code' }],
      }),
    }),
  );
  const body = (await res.json()) as { content?: Array<{ text?: string }> };
  return { status: res.status, text: body.content?.[0]?.text };
}

/** Codex's request, built from the config `setup codex` wrote (wire_api = responses). */
async function codexAsks(device: Device, gateway: LocalGateway) {
  const toml = readFileSync(join(device.home, '.codex', 'config.toml'), 'utf8');
  const model = /^model = "([^"]+)"/m.exec(toml)?.[1];
  const base = /^base_url = "([^"]+)"/m.exec(toml)?.[1];
  const auth = /Authorization = "([^"]+)"/.exec(toml)?.[1];
  expect(/^wire_api = "responses"/m.test(toml)).toBe(true);
  const res = await gateway.handler(
    toGateway(`${base}/responses`, {
      headers: { authorization: auth ?? '', 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: 'hello from codex' }),
    }),
  );
  const body = (await res.json()) as { output?: Array<{ content?: Array<{ text?: string }> }> };
  return { status: res.status, text: body.output?.find((o) => o.content)?.content?.[0]?.text };
}

async function machine(webToken: string, name: string) {
  const device = world.device({ webToken, interactive: false, stdin: `${PASSPHRASE}\n` });
  expect(await device.run('login', '--name', name, '--passphrase-stdin', '--json')).toBe(ExitCode.ok);
  expect(device.io.json()).toMatchObject({ vault: 'unlocked' });
  expect(await device.run('sync', '--json')).toBe(ExitCode.ok);
  return device;
}

describe('Gate B', () => {
  let webToken: string;
  let a: Device;
  let b: Device;
  const gateways = new Map<Device, LocalGateway>();

  beforeAll(async () => {
    await world.liveReady;
    webToken = await world.seedAccount('u-gate', 'gate@example.com');
    const vault = await world.createAccountVault('u-gate', webToken);
    await addFromWeb(webToken, {
      key: await importVaultKey(vault.vaultKey),
      userId: 'u-gate',
      keyVersion: 1,
    });
  });

  it('B1.2 two machines: login, unlock, setup claude-code, setup codex', async () => {
    a = await machine(webToken, 'machine-a');
    b = await machine(webToken, 'machine-b');
    for (const device of [a, b]) {
      expect(await device.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
      expect(device.io.json()).toEqual([expect.objectContaining({ name: 'coding', models: ['qwen-coder'] })]);
      expect(await device.run('setup', 'claude-code', '--json')).toBe(ExitCode.ok);
      expect(await device.run('setup', 'codex', '--json')).toBe(ExitCode.ok);
      gateways.set(device, await createLocalGateway(device.services));
    }
  });

  it('B1.3 both tools complete a request through the local gateway, with no key re-entry', async () => {
    for (const device of [a, b]) {
      const gateway = gateways.get(device) as LocalGateway;
      expect(await claudeCodeAsks(device, gateway)).toEqual({
        status: 200,
        text: 'echo: hello from claude code',
      });
      // Claude Code also sends its own model names; setup aliased them to the profile.
      expect(await claudeCodeAsks(device, gateway, 'claude-sonnet-4-5')).toEqual({
        status: 200,
        text: 'echo: hello from claude code',
      });
      expect(await codexAsks(device, gateway)).toEqual({ status: 200, text: 'echo: hello from codex' });
    }
  });

  it('B2 a key added on machine A works on machine B within 10 s', async () => {
    const token = await world.seedAccount('u-live', 'live@example.com');
    await world.createAccountVault('u-live', token);
    const first = await machine(token, 'first');
    const second = await machine(token, 'second');
    expect(await second.run('setup', 'generic', '--json')).toBe(ExitCode.ok);
    const { base_url, token: toolToken } = second.io.json<{ base_url: string; token: string }>();
    const gateway = await createLocalGateway(second.services);
    const live = await startLiveSync(second.services, API, gateway.reload);
    expect(live).toBeDefined();
    lives.push(live as LiveSync);
    await expect.poll(() => world.hub?.connections('u-live')).toBe(1);

    const ask = async () =>
      (
        await gateway.handler(
          toGateway(`${base_url}/chat/completions`, {
            headers: { authorization: `Bearer ${toolToken}`, 'content-type': 'application/json' },
            body: JSON.stringify({ model: 'groq/qwen-coder', messages: [{ role: 'user', content: 'ping' }] }),
          }),
        )
      ).status;
    expect(await ask()).not.toBe(200); // no key on this account yet

    const started = Date.now();
    first.io.stdin = `${GROQ_KEY}\n`;
    expect(await first.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    await expect.poll(ask, { timeout: 10_000, interval: 100 }).toBe(200);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('B4 with the API stopped both machines keep serving, and changes sync after it restarts', async () => {
    world.api.down = true;
    try {
      for (const device of [a, b]) {
        const gateway = gateways.get(device) as LocalGateway;
        expect((await codexAsks(device, gateway)).status).toBe(200);
      }
      expect(await a.run('profiles', 'add', 'offline', '--model', 'qwen-coder')).toBe(ExitCode.ok);
      expect(a.io.stderr.join('\n')).toContain('sync is paused');
      expect(await b.run('sync', '--json')).toBe(ExitCode.quotaOrPaused);
    } finally {
      world.api.down = false;
    }
    expect(await a.run('sync', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ pending: 0 });
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await b.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
    expect(
      b.io
        .json<Array<{ name: string }>>()
        .map((p) => p.name)
        .sort(),
    ).toEqual(['coding', 'offline']);
  });
});
