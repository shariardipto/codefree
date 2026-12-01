// SPDX-License-Identifier: Apache-2.0
// Gate B, end to end on the CLI side (doc/11-roadmap.md; e2e/gate-b runs these), on Phase 5's settings document:
// keys are added the way the website adds them; two machines sign in (no passphrase) and set up Claude Code and
// Codex; both tools complete a request through the local gateway with no key re-entry. A key added on one machine
// works on the other's running gateway on its first request, which reads the settings when it meets a model it
// doesn't know (ADR-042). With the API down both machines keep serving. Providers are the recorded fixture.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalGateway, type LocalGateway, ON_DEMAND_EVERY_MS } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

type Device = ReturnType<typeof world.device>;
/** A tool's request as it reaches the gateway's HTTP server, which always carries a Host header. */
const toGateway = (url: string, init: { headers: Record<string, string>; body: string }) =>
  new Request(url, {
    method: 'POST',
    headers: { host: new URL(url).host, ...init.headers },
    body: init.body,
  });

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
  const device = world.device({ webToken, interactive: false });
  expect(await device.run('login', '--name', name, '--json')).toBe(ExitCode.ok);
  expect(device.io.json()).toMatchObject({ signed_in: true });
  return device;
}

describe('Gate B', () => {
  let webToken: string;
  let a: Device;
  let b: Device;
  const gateways = new Map<Device, LocalGateway>();

  beforeAll(async () => {
    webToken = await world.seedAccount('u-gate', 'gate@example.com');
    await world.addFromWeb(webToken);
  });

  it('B1.2 two machines: login, setup claude-code, setup codex', async () => {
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

  it('B2 a key added on machine A works on machine B on its first request, with no live server', async () => {
    const token = await world.seedAccount('u-live', 'live@example.com');
    const first = await machine(token, 'first');
    const second = await machine(token, 'second');
    expect(await second.run('setup', 'generic', '--json')).toBe(ExitCode.ok);
    const { base_url, token: toolToken } = second.io.json<{ base_url: string; token: string }>();
    const gateway = await createLocalGateway(second.services);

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
    first.io.stdin = `${GROQ_KEY}\n`;
    expect(await first.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    // A failing request reads the settings at most every 5 minutes; the next one after that finds the new key.
    await second.services.clock.sleep(ON_DEMAND_EVERY_MS);
    expect(await ask()).toBe(200);
  });

  it('B4 with the API stopped both machines keep serving, and a change saves once it restarts', async () => {
    world.api.down = true;
    try {
      for (const device of [a, b]) {
        const gateway = gateways.get(device) as LocalGateway;
        expect((await codexAsks(device, gateway)).status).toBe(200);
      }
      // A settings change needs the account: it says so, and changes nothing.
      expect(await a.run('profiles', 'add', 'offline', '--model', 'qwen-coder')).toBe(ExitCode.error);
      expect(a.io.stderr.join('\n')).toContain("Can't reach");
      expect(await b.run('sync', '--json')).toBe(ExitCode.error);
    } finally {
      world.api.down = false;
    }
    expect(await a.run('profiles', 'add', 'offline', '--model', 'qwen-coder', '--json')).toBe(ExitCode.ok);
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
