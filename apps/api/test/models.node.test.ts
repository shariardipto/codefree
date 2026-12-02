// SPDX-License-Identifier: Apache-2.0
// The server lists a provider's models with the user's key (ADR-047; src/routes/models.ts), against a scripted
// provider: only the model-list address is called, paid models are dropped, and no key is logged or returned.
import type { FreeList } from '@codefree/catalog';
import { emptySettings } from '@codefree/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createNodeDeps } from '../src/node.js';
import { ORIGIN, post, req, seedSession, seedUser } from './api.suite.js';

const KEY = 'gsk_secret_key_0123456789';
const freeList: FreeList = {
  format: 1,
  generated_at: '2026-12-02T00:00:00Z',
  providers: [
    {
      id: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      auth: { type: 'bearer' },
      discovery: { type: 'openai-models' },
      free: {
        kind: 'plan',
        rule: 'named',
        ids: ['openai/gpt-oss-120b', 'qwen/*'],
        billing_note: 'Keep billing off.',
        source: ['https://console.groq.com/docs/rate-limits'],
        checked: '2026-12-02',
      },
      models: { 'openai/gpt-oss-120b': 'plan' },
      hidden: ['qwen/qwen-paid'],
    },
  ],
};

let deps: ReturnType<typeof createNodeDeps>;
let app: ReturnType<typeof createApp>;
let called: string[];
let answer: (url: URL, init: RequestInit) => Response | Promise<Response>;
const usual = () =>
  Response.json({
    data: [
      { id: 'openai/gpt-oss-120b' },
      { id: 'qwen/qwen3.8-27b' },
      { id: 'qwen/qwen-paid' },
      { id: 'llama-3.3-70b-versatile' },
    ],
  });

beforeEach(async () => {
  deps = createNodeDeps({
    dbPath: ':memory:',
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: ORIGIN,
    keyEncryptionKey: 'k1:Ae6s1Q0V9mHq3xT2bY7cW4nR8pK5jL0dF1gS6hU2vZw',
  });
  called = [];
  answer = () => usual();
  deps.freeList = async () => freeList;
  deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    called.push(
      `${url.origin}${url.pathname} ${new Headers(init?.headers).get('authorization') ? 'with key' : ''}`,
    );
    return answer(url, init ?? {});
  }) as typeof fetch;
  app = createApp(() => deps);
  await seedUser(deps.db, 'u1', 'ada@example.com');
  await seedSession(deps.db, 'u1', 'cli', 'cli-token');
  const settings = {
    ...emptySettings(),
    connections: [{ id: 'c1', provider: 'groq', label: 'Groq', enabled: true }],
  };
  const res = await app.request(
    req('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings }),
      headers: { authorization: 'Bearer cli-token', 'content-type': 'application/json', 'if-match': '"0"' },
    }),
  );
  expect(res.status).toBe(200);
});
afterEach(() => deps.close());

const putKey = (key = KEY) =>
  app.request(
    req('/api/v1/keys/c1', {
      method: 'PUT',
      body: JSON.stringify({ key }),
      headers: { authorization: 'Bearer cli-token', 'content-type': 'application/json' },
    }),
  );
const lists = async () => {
  const res = await app.request(req('/api/v1/settings', { headers: { authorization: 'Bearer cli-token' } }));
  return ((await res.json()) as { lists: Record<string, { models: string[]; error?: string }> }).lists;
};

describe('the server lists models with the key (ADR-047)', () => {
  it('on key save: calls only the model-list address, keeps the free ids and drops paid ones', async () => {
    const logged = vi.spyOn(console, 'log');
    const errors = vi.spyOn(console, 'error');
    const res = await putKey();
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain(KEY);
    expect(called).toEqual(['https://api.groq.com/openai/v1/models with key']);
    expect((await lists()).c1).toEqual({
      models: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'],
      listed_at: expect.any(Number),
    });
    for (const spy of [logged, errors]) expect(JSON.stringify(spy.mock.calls)).not.toContain(KEY);
  });

  it('saves why a list failed, without the key, and still saves the key', async () => {
    answer = () => Response.json({ error: { message: `bad key ${KEY}` } }, { status: 401 });
    expect((await putKey()).status).toBe(200);
    const c1 = (await lists()).c1;
    expect(c1?.models).toEqual([]);
    expect(c1?.error).toBe("The provider didn't list its models: the key was refused.");
    expect(JSON.stringify(c1)).not.toContain(KEY);

    answer = () => new Response(null, { status: 302, headers: { location: 'https://evil.example/models' } });
    await putKey();
    expect((await lists()).c1?.error).toContain('redirected');
    expect(called.every((c) => c.startsWith('https://api.groq.com/'))).toBe(true);

    answer = () => new Response('x'.repeat(2 * 1024 * 1024 + 10));
    await putKey();
    expect((await lists()).c1?.error).toBe('The model list is larger than 2 MB.');
  });

  it('lists a connection the settings add after its key was saved, in the same write', async () => {
    const key = await app.request(
      req('/api/v1/keys/c2', {
        method: 'PUT',
        body: JSON.stringify({ key: KEY }),
        headers: { authorization: 'Bearer cli-token', 'content-type': 'application/json' },
      }),
    );
    const { version } = (await key.json()) as { version: string };
    expect((await lists()).c2).toBeUndefined(); // not in the settings yet: nothing to list
    const settings = {
      ...emptySettings(),
      connections: [
        { id: 'c1', provider: 'groq', label: 'Groq', enabled: true },
        { id: 'c2', provider: 'groq', label: 'Groq 2', enabled: true },
      ],
    };
    const res = await app.request(
      req('/api/v1/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings }),
        headers: {
          authorization: 'Bearer cli-token',
          'content-type': 'application/json',
          'if-match': `"${version}"`,
        },
      }),
    );
    expect(res.status).toBe(200);
    expect((await lists()).c2?.models).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
  });

  it('refreshes one connection on request, and lists only those over a day old otherwise', async () => {
    await putKey();
    called = [];
    const refresh = (body: object) =>
      app.request(post('/api/v1/models/refresh', body, { authorization: 'Bearer cli-token' }));
    let res = await refresh({});
    expect(await res.json()).toMatchObject({ refreshed: [] }); // listed a moment ago
    expect(called).toEqual([]);
    answer = () => Response.json({ data: [{ id: 'qwen/new-one' }] });
    res = await refresh({ connection: 'c1' });
    expect(await res.json()).toMatchObject({ refreshed: ['c1'], version: expect.any(String) });
    expect(called).toEqual(['https://api.groq.com/openai/v1/models with key']);
    expect((await lists()).c1?.models).toEqual(['qwen/new-one']);
  });
});
