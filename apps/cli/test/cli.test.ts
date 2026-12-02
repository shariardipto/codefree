// SPDX-License-Identifier: Apache-2.0
// The CLI end to end: two machines, one account, the real API in-process and a fixture provider.

import { clientSchema } from '@codefree/db/client';
import { afterAll, describe, expect, it } from 'vitest';
import { createLocalGateway } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

describe('codefree CLI', () => {
  it('signed out, only sign-in, help and version work, and a running gateway answers nothing (ADR-049)', async () => {
    const d = world.device({ interactive: false, signedIn: false });
    expect(await d.run('help')).toBe(ExitCode.ok);
    expect(await d.run('version')).toBe(ExitCode.ok);
    for (const argv of [
      ['providers', 'list'],
      ['models'],
      ['gateway'],
      ['setup', 'generic'],
      ['usage'],
      ['whoami'],
    ]) {
      expect(await d.run(...argv, '--json')).toBe(ExitCode.authRequired);
      expect(d.io.json()).toMatchObject({ error: { code: 'auth_required' } });
    }
    const gateway = await createLocalGateway(d.services);
    const res = await gateway.handler(
      new Request('http://127.0.0.1:4141/v1/models', { headers: { host: '127.0.0.1:4141' } }),
    );
    expect(res.status).toBe(401);
    gateway.close();
  });

  it('two machines: sign in, add a key, pick a model, chat, and the second machine uses the same key', async () => {
    const webToken = await world.seedAccount('u1', 'ada@example.com');

    // Machine A: sign in (no passphrase, no unlock: ADR-041).
    const a = world.device({ webToken });
    expect(await a.run('whoami')).toBe(ExitCode.authRequired);
    expect(await a.run('login', '--name', 'laptop', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual({ signed_in: true, email: 'ada@example.com', server: 'http://api.test' });

    a.io.stdin = `${GROQ_KEY}\n`;
    expect(await a.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ provider: 'groq', models: 2 });
    expect(world.providerCalls).toContain('GET /openai/v1/models');

    // Pick the model: it becomes the default profile's model.
    expect(await a.run('models', 'use', 'qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ model: 'qwen-coder', profile: 'coding' });
    expect(await a.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual([{ name: 'coding', mode: 'pinned', strategy: null, models: ['qwen-coder'] }]);

    expect(await a.run('chat', 'hello', 'there', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({
      model: 'codefree/coding',
      route: 'groq/qwen-coder',
      text: 'echo: hello there',
    });
    expect(await a.run('usage', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({
      usage: [{ provider: 'groq', model: 'qwen-coder', requests: 1, input_tokens: 4, output_tokens: 3 }],
    });

    expect(await a.run('whoami', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ email: 'ada@example.com', device: { name: 'laptop', kind: 'cli' } });

    // Machine B: a CI runner, no prompts. Signing in is all it takes.
    const b = world.device({ webToken, interactive: false });
    expect(await b.run('login', '--json')).toBe(ExitCode.ok);
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await b.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([
      expect.objectContaining({ provider: 'groq', model: 'qwen-coder', enabled: true, keys: ['…mnop'] }),
    ]);
    expect(await b.run('chat', 'from', 'b', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ model: 'codefree/coding', text: 'echo: from b' });

    // The server keeps the key sealed (ADR-041), and the settings hold no key.
    const { serverSchema } = await import('@codefree/db');
    const keys = JSON.stringify(await world.deps.db.select().from(serverSchema.providerKey));
    expect(keys).not.toContain(GROQ_KEY);
    const settings = JSON.stringify(await world.deps.db.select().from(serverSchema.userSettings));
    expect(settings).toContain('qwen-coder');
    expect(settings).not.toContain(GROQ_KEY);
  });

  it('marks embedding models, and the gateway sends /v1/embeddings to them only', async () => {
    const d = world.device({
      interactive: false,
      stdin: `${GROQ_KEY}
`,
    });
    expect(
      await d.run('providers', 'add', 'groq', '--key-stdin', '--embedding', 'qwen-embed', '--json'),
    ).toBe(ExitCode.ok);
    expect(d.io.json()).toMatchObject({ provider: 'groq', models: 3 });
    const [connection] = await d.db.select().from(clientSchema.connection);
    const models = (connection?.discovery as { models?: Array<{ id: string }> } | undefined)?.models ?? [];
    expect(models.find((m) => m.id === 'qwen-embed')).toEqual({
      id: 'qwen-embed',
      context_window: 8192,
      embedding: true,
      assumed: true,
    });
    expect(await d.run('setup', 'generic', '--json')).toBe(ExitCode.ok);
    const { base_url, token } = d.io.json<{ base_url: string; token: string }>();
    const gateway = await createLocalGateway(d.services);
    const ask = (body: object) =>
      gateway.handler(
        new Request(`${base_url}/embeddings`, {
          method: 'POST',
          headers: {
            host: new URL(base_url).host,
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        }),
      );
    const res = await ask({ model: 'groq/qwen-embed', input: 'hello', encoding_format: 'float' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: [{ embedding: [0.5, -0.25, 1] }], model: 'qwen-embed' });
    const chatModel = await ask({ model: 'groq/qwen-coder', input: 'hello' });
    expect(chatModel.status).toBe(400);
    expect(await chatModel.json()).toMatchObject({
      error: { message: expect.stringMatching(/not an embedding model/) },
    });
  });

  it('has no unlock step any more, and maps failures to exit codes and --json errors', async () => {
    const webToken = await world.seedAccount('u2', 'bo@example.com');
    const c = world.device({ webToken });
    expect(await c.run('login', '--json')).toBe(ExitCode.ok);
    expect(await c.run('unlock')).toBe(ExitCode.usage);
    expect(await c.run('lock')).toBe(ExitCode.usage);
    expect(await c.run('profiles', 'add', 'Bad Name', '--model', 'm', '--json')).toBe(ExitCode.usage);
    expect(await c.run('models', 'use', 'nothing-offers-this', '--json')).toBe(ExitCode.usage);
    expect(await c.run('frobnicate')).toBe(ExitCode.usage);
    expect(await c.run('providers', 'add', 'not-a-provider')).toBe(ExitCode.usage);
    expect(await c.run('logout', '--json')).toBe(ExitCode.ok);
    expect(await c.run('whoami')).toBe(ExitCode.authRequired);
  });

  it('works without an account for local commands, and doctor reports what it finds', async () => {
    const d = world.device({ interactive: false });
    expect(await d.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual([]);
    expect(await d.run('tokens', 'list', '--json')).toBe(ExitCode.ok);
    expect(await d.run('doctor', '--json')).toBe(ExitCode.error); // memory-only secrets fail the check
    const report = d.io.json<{ checks: Array<{ check: string; ok: boolean }> }>();
    // No clock check here: the in-process API sends no Date header.
    expect(report.checks.map((c) => c.check)).toEqual([
      'server',
      'session',
      'catalog',
      'providers',
      'settings',
      'secrets',
      'manifests',
    ]);
    expect(report.checks.find((c) => c.check === 'server')?.ok).toBe(true);
    expect(await d.run('help')).toBe(ExitCode.ok);
    expect(d.io.stdout.at(-1)).toContain('codefree');
  });
});
