// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  type Connection,
  createResolver,
  MemoryHealthStore,
  type ModelFacts,
  matchAlias,
  modelIds,
  planRoute,
  type ResolverData,
  resolveName,
} from '../src/index.js';
import { createGateway, GatewayError, generateToolToken, hashToken } from '../src/server/index.js';

const facts = (id: string, extra: Partial<ModelFacts> = {}): ModelFacts => ({
  id,
  contextWindow: 128_000,
  tools: true,
  ...extra,
});
const connection = (
  id: string,
  models: ModelFacts[],
  keys = 1,
  extra: Partial<Connection> = {},
): Connection => ({
  id,
  provider: id,
  endpoint: { protocol: 'openai-chat', baseUrl: `https://${id}.example/v1`, auth: { type: 'bearer' } },
  trainsOnInputs: false,
  models,
  keys: Array.from({ length: keys }, (_, k) => ({
    id: `${id}-key${k + 1}`,
    secret: async () => `${id}-secret-${k + 1}`,
  })),
  ...extra,
});

const data: ResolverData = {
  connections: [
    connection('groq', [facts('llama-3.3-70b', { quality: 0.6 }), facts('qwen-coder', { quality: 0.7 })], 2),
    connection('cerebras', [facts('llama-3.3-70b', { quality: 0.6 })]),
    connection('openrouter', [facts('deepseek-chat', { quality: 0.8 })], 1, { trainsOnInputs: true }),
  ],
  profiles: [
    {
      name: 'coding',
      mode: 'pinned',
      models: [{ model: 'qwen-coder' }, { model: 'llama-3.3-70b', connectionId: 'cerebras' }],
    },
    {
      name: 'chat',
      mode: 'auto',
      strategy: 'quality',
      filters: { privateOnly: true, maxAttempts: 4 },
      models: [],
    },
    { name: 'empty', mode: 'pinned', models: [] },
    { name: 'keyless', mode: 'pinned', models: [{ model: 'gpt-x' }] },
  ],
  aliases: [
    { name: '*sonnet*', target: { kind: 'profile', name: 'coding' } },
    { name: 'claude-sonnet-*-fast', target: { kind: 'profile', name: 'chat' } },
    { name: 'haiku', target: { kind: 'model', name: 'llama-3.3-70b' } },
    { name: 'broken', target: { kind: 'profile', name: 'gone' } },
  ],
};

const routes = (name: string) =>
  resolveName(data, name).upstreams.map((u) => `${u.route.keyId}:${u.route.model}`);

describe('profiles', () => {
  it('a pinned profile keeps its order, expands keys, and honours a connection pin', () => {
    expect(routes('codefree/coding')).toEqual([
      'groq-key1:qwen-coder',
      'groq-key2:qwen-coder',
      'cerebras-key1:llama-3.3-70b',
    ]);
    expect(routes('coding')).toEqual(routes('codefree/coding'));
    expect(resolveName(data, 'coding').policy).toEqual({ strategy: 'ordered', explore: false });
  });

  it('an auto profile with an empty pool uses every enabled model, with its strategy and filters', () => {
    const chat = resolveName(data, 'codefree/chat');
    expect(chat.upstreams).toHaveLength(6); // groq 2 models x 2 keys, cerebras 1, openrouter 1
    expect(chat.policy).toEqual({ strategy: 'quality', explore: true, maxAttempts: 4, privateOnly: true });
  });

  it('carries the catalog facts and data policy into each route', () => {
    const [first] = resolveName(data, 'codefree/chat').upstreams.filter(
      (u) => u.route.provider === 'openrouter',
    );
    expect(first?.route).toMatchObject({
      provider: 'openrouter',
      model: 'deepseek-chat',
      quality: 0.8,
      trainsOnInputs: true,
    });
  });

  it('decrypts a key only when asked, per key', async () => {
    const [a, b] = resolveName(data, 'coding').upstreams;
    expect(await a?.apiKey()).toBe('groq-secret-1');
    expect(await b?.apiKey()).toBe('groq-secret-2');
  });
});

describe('aliases', () => {
  it('prefers an exact alias, then the most specific pattern', () => {
    expect(matchAlias(data.aliases, 'claude-sonnet-4-5')?.name).toBe('*sonnet*');
    expect(matchAlias(data.aliases, 'claude-sonnet-4-5-fast')?.name).toBe('claude-sonnet-*-fast');
    expect(matchAlias(data.aliases, 'HAIKU')?.name).toBe('haiku');
    expect(matchAlias(data.aliases, 'gpt-4o')).toBeUndefined();
  });

  it('resolves through an alias to a profile or a model', () => {
    expect(routes('claude-sonnet-4-5-20250929')).toEqual(routes('coding'));
    expect(routes('haiku')).toEqual([
      'groq-key1:llama-3.3-70b',
      'groq-key2:llama-3.3-70b',
      'cerebras-key1:llama-3.3-70b',
    ]);
  });

  it("falls back to a model enabled on any connection, or one provider's copy", () => {
    expect(routes('deepseek-chat')).toEqual(['openrouter-key1:deepseek-chat']);
    expect(routes('cerebras/llama-3.3-70b')).toEqual(['cerebras-key1:llama-3.3-70b']);
  });
});

describe('errors that say exactly what is wrong', () => {
  const message = (name: string) => {
    try {
      resolveName(data, name);
    } catch (e) {
      expect(e).toBeInstanceOf(GatewayError);
      return `${(e as GatewayError).type}: ${(e as GatewayError).message}`;
    }
    return 'resolved';
  };

  it('names the gap', () => {
    expect(message('gpt-4o')).toMatch(
      /^not_found: No profile, alias or enabled model is called 'gpt-4o'\. Available: codefree\/coding/,
    );
    expect(message('codefree/nope')).toMatch(/^not_found: .*'codefree\/nope'/);
    expect(message('broken')).toBe(
      "not_found: Alias 'broken' points to profile 'gone', which doesn't exist.",
    );
    expect(message('codefree/empty')).toMatch(/lists no models/);
    expect(message('codefree/keyless')).toBe(
      "invalid_request: Profile 'keyless' has no usable model: none of gpt-x is a free model enabled on a connection with a key.",
    );
  });

  it('lists profiles, exact aliases and models for /v1/models', () => {
    expect(modelIds(data)).toEqual([
      'codefree/coding',
      'codefree/chat',
      'codefree/empty',
      'codefree/keyless',
      'haiku',
      'broken',
      'llama-3.3-70b',
      'qwen-coder',
      'deepseek-chat',
    ]);
  });
});

describe('resolver in the gateway', () => {
  it('routes a Claude model name through an alias to a pinned profile, failing over across keys', async () => {
    const calls: string[] = [];
    const fixture = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      calls.push(`${new URL(req.url).hostname} ${req.headers.get('authorization')}`);
      if (req.headers.get('authorization') === 'Bearer groq-secret-1') {
        return Response.json({ error: { message: 'busy' } }, { status: 503 });
      }
      return Response.json({
        id: 'c',
        object: 'chat.completion',
        created: 1,
        model: 'qwen-coder',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }) as typeof fetch;
    const token = generateToolToken();
    const hash = await hashToken(token);
    const gateway = createGateway({
      port: 4141,
      adminToken: 'admin',
      tokens: {
        lookup: async (h) =>
          h === hash ? { tool: 'claude-code', profile: null, scopes: ['gateway'] } : undefined,
      },
      resolver: createResolver(() => data),
      health: new MemoryHealthStore(),
      fetch: fixture,
    });
    const res = await gateway(
      new Request('http://127.0.0.1:4141/v1/messages', {
        method: 'POST',
        headers: { host: '127.0.0.1:4141', 'x-api-key': token, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-sonnet-4-5',
          max_tokens: 50,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe('groq/qwen-coder; fallbacks=groq/qwen-coder');
    expect(calls).toEqual(['groq.example Bearer groq-secret-1', 'groq.example Bearer groq-secret-2']);
    expect(await res.json()).toMatchObject({ type: 'message', content: [{ type: 'text', text: 'ok' }] });
  });
});

describe('paid models (ADR-045, R13)', () => {
  const mixed: ResolverData = {
    connections: [
      connection('groq', [facts('free-a', { quality: 0.5 }), facts('paid-b', { quality: 0.9, paid: true })]),
      connection('cerebras', [facts('paid-b', { paid: true }), facts('free-c')]),
    ],
    profiles: [
      { name: 'auto', mode: 'auto', models: [] },
      { name: 'pinned', mode: 'pinned', models: [{ model: 'paid-b' }, { model: 'free-a' }] },
      { name: 'paid-only', mode: 'pinned', models: [{ model: 'paid-b' }] },
    ],
    aliases: [{ name: 'best', target: { kind: 'model', name: 'paid-b' } }],
  };

  it('refuses a paid model by name, bare or provider-scoped, with a 403', () => {
    for (const name of ['paid-b', 'groq/paid-b']) {
      let error: unknown;
      try {
        resolveName(mixed, name);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(GatewayError);
      expect((error as GatewayError).type).toBe('permission'); // 403
      expect((error as GatewayError).message).toMatch(/paid model/);
    }
  });

  it('never falls back to a paid model: profiles and auto pools hold only free ones', () => {
    const auto = resolveName(mixed, 'codefree/auto').upstreams.map((u) => u.route.model);
    expect(new Set(auto)).toEqual(new Set(['free-a', 'free-c']));
    expect(resolveName(mixed, 'codefree/pinned').upstreams.map((u) => u.route.model)).toEqual(['free-a']);
    expect(() => resolveName(mixed, 'codefree/paid-only')).toThrow(/no usable model.*free model/);
    expect(() => resolveName(mixed, 'best')).toThrow(/paid model/);
  });

  it('lists only free models', () => {
    expect(modelIds(mixed)).not.toContain('paid-b');
    expect(modelIds(mixed)).toEqual(expect.arrayContaining(['free-a', 'free-c']));
  });
});

describe('Auto and Manual (ADR-048)', () => {
  const sized: ResolverData = {
    connections: [
      connection('groq', [
        facts('small-8b', { size: 'small', quality: 0.99 }),
        facts('big-120b', { size: 'large', quality: 0.1 }),
        facts('paid-x', { size: 'frontier', paid: true }),
      ]),
      connection('nvidia', [
        facts('ultra-550b', { size: 'frontier', quality: 0.2 }),
        facts('mid-27b', { size: 'medium' }),
      ]),
    ],
    profiles: [],
    aliases: [],
  };
  const order = (data: ResolverData, name = 'codefree/coding') => {
    const { upstreams, policy } = resolveName(data, name);
    const plan = planRoute(
      upstreams.map((u) => u.route),
      { inputTokens: 10, maxOutputTokens: 10 },
      policy,
      new MemoryHealthStore(),
      { now: 0, random: () => 0.5 },
    );
    return plan.routes.map((r) => r.model);
  };

  it('Auto, the default, uses every free model best first: size class, then score', () => {
    expect(order(sized)).toEqual(['ultra-550b', 'big-120b', 'mid-27b', 'small-8b']);
    expect(order(sized, 'codefree/auto')).toEqual(['ultra-550b', 'big-120b', 'mid-27b', 'small-8b']);
    expect(modelIds(sized)).toContain('codefree/coding');
  });

  it('Manual follows the user’s on/off choices and order exactly', () => {
    const manual: ResolverData = {
      ...sized,
      mode: {
        kind: 'manual',
        entries: [
          { connectionId: 'groq', model: 'small-8b', on: true },
          { connectionId: 'nvidia', model: 'ultra-550b', on: false },
          { connectionId: 'nvidia', model: 'mid-27b', on: true },
          { connectionId: 'groq', model: 'paid-x', on: true },
        ],
      },
    };
    expect(order(manual)).toEqual(['small-8b', 'mid-27b']);
    const none = { ...manual, mode: { kind: 'manual' as const, entries: [] } };
    expect(() => resolveName(none, 'codefree/coding')).toThrow(/no free model turned on/);
  });

  it('a profile of the default name stays the user’s own', () => {
    const own: ResolverData = {
      ...sized,
      profiles: [{ name: 'coding', mode: 'pinned', models: [{ model: 'mid-27b' }] }],
    };
    expect(order(own)).toEqual(['mid-27b']);
  });
});
