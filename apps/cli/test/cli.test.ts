// SPDX-License-Identifier: Apache-2.0
// The CLI end to end: two machines, one account, the real API in-process and a fixture provider.

import { clientSchema } from '@codefree/db/client';
import { afterAll, describe, expect, it } from 'vitest';
import { createLocalGateway } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { createWorld, GROQ_KEY, PASSPHRASE } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

describe('codefree CLI', () => {
  it('two machines: sign in, unlock, add a key, chat, and the second machine uses the synced key', async () => {
    const webToken = await world.seedAccount('u1', 'ada@example.com');
    await world.createAccountVault('u1', webToken);

    // Machine A: interactive.
    const a = world.device({ webToken, answers: [PASSPHRASE] });
    expect(await a.run('whoami')).toBe(ExitCode.authRequired);
    expect(await a.run('login', '--name', 'laptop', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual({
      signed_in: true,
      email: 'ada@example.com',
      server: 'http://api.test',
      vault: 'unlocked',
    });

    a.io.stdin = `${GROQ_KEY}\n`;
    expect(await a.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ provider: 'groq', models: 2 });
    expect(world.providerCalls).toContain('GET /openai/v1/models');

    expect(await a.run('profiles', 'add', 'coding', '--model', 'qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await a.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual([{ name: 'coding', mode: 'pinned', strategy: null, models: ['qwen-coder'] }]);

    expect(await a.run('chat', 'hello', 'there', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual({
      model: 'codefree/coding',
      route: 'groq/qwen-coder',
      text: 'echo: hello there',
    });
    expect(await a.run('usage', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({
      usage: [{ provider: 'groq', model: 'qwen-coder', requests: 1, input_tokens: 4, output_tokens: 3 }],
    });

    expect(await a.run('whoami', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({
      email: 'ada@example.com',
      vault: 'unlocked',
      device: { name: 'laptop', kind: 'cli' },
    });

    // Machine B: a CI runner, no prompts, passphrase on stdin.
    const b = world.device({ webToken, interactive: false, stdin: `${PASSPHRASE}\n` });
    expect(await b.run('login', '--passphrase-stdin', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ vault: 'unlocked' });
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ pending: 0, unreadable: 0 });
    expect(await b.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([expect.objectContaining({ provider: 'groq', models: 2, keys: ['…mnop'] })]);
    expect(await b.run('chat', 'from', 'b', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ model: 'codefree/coding', text: 'echo: from b' });

    // The server only ever saw ciphertext.
    const stored = JSON.stringify(
      await world.deps.db.select().from((await import('@codefree/db')).serverSchema.syncItem),
    );
    expect(stored).not.toContain(GROQ_KEY);
    expect(stored).not.toContain('qwen-coder');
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

  it('refuses to work locked, and maps failures to exit codes and --json errors', async () => {
    const webToken = await world.seedAccount('u2', 'bo@example.com');
    await world.createAccountVault('u2', webToken);
    const c = world.device({ webToken, answers: ['wrong passphrase!!'] });
    expect(await c.run('login', '--json')).toBe(ExitCode.error);
    expect(c.io.json()).toEqual({ error: { code: 'wrong_secret', message: 'Wrong passphrase.' } });
    c.io.stdin = PASSPHRASE;
    expect(await c.run('unlock', '--passphrase-stdin', '--json')).toBe(ExitCode.ok);
    expect(await c.run('lock')).toBe(ExitCode.ok);
    expect(await c.run('profiles', 'add', 'x', '--model', 'm', '--json')).toBe(ExitCode.authRequired);
    expect(c.io.json()).toMatchObject({ error: { code: 'locked' } });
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
      'vault',
      'secrets',
      'manifests',
      'local data',
    ]);
    expect(report.checks.find((c) => c.check === 'server')?.ok).toBe(true);
    expect(await d.run('help')).toBe(ExitCode.ok);
    expect(d.io.stdout.at(-1)).toContain('codefree');
  });
});
