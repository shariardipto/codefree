// SPDX-License-Identifier: Apache-2.0
// The local gateway against fixture providers (no live calls).
import { describe, expect, it } from 'vitest';
import { MemoryHealthStore, type Route } from '../src/index.js';
import {
  assertUrlAllowed,
  classifyAddress,
  createGateway,
  type GatewayOptions,
  generateToolToken,
  hashToken,
  sameSecret,
  type ToolToken,
  tokenFromHeaders,
  type Upstream,
  type UsageEntry,
} from '../src/server/index.js';

const PORT = 4141;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'admin-secret-token';

const chatCompletion = (content: string) => ({
  id: 'chatcmpl-1',
  object: 'chat.completion',
  created: 1,
  model: 'fixture-model',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
});

const chunk = (delta: object, finish: string | null = null, usage?: object) =>
  `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;

/** Fixture providers by host: `ok`, `limited` (429), `text` (tool call written as text), `slow` (paused stream). */
async function fixtureFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  const body = (await req.json()) as { stream?: boolean; model: string };
  if (url.hostname === 'limited.example') {
    return Response.json({ error: { message: 'Rate limit reached. Try again in 30s.' } }, { status: 429 });
  }
  if (url.hostname === 'text.example') {
    return Response.json(
      chatCompletion('<tool_call>{"name":"get_weather","arguments":{"city":"Paris"}}</tool_call>'),
    );
  }
  if (!body.stream) return Response.json(chatCompletion(`Hello from ${url.hostname} (${body.model})`));
  const parts = [
    chunk({ role: 'assistant', content: 'Hel' }),
    chunk({ content: 'lo' }),
    chunk({}, 'stop', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }),
    'data: [DONE]\n\n',
  ];
  const pause = url.hostname === 'slow.example' ? 60 : 0;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const part of parts) {
        if (pause) await new Promise((r) => setTimeout(r, pause));
        controller.enqueue(encoder.encode(part));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

const route = (host: string, extra: Partial<Route> = {}): Route => ({
  keyId: `key-${host}`,
  provider: host.split('.')[0] ?? host,
  model: 'fixture-model',
  contextWindow: 128_000,
  tools: true,
  vision: false,
  jsonSchema: true,
  trainsOnInputs: false,
  ...extra,
});
const upstream = (host: string, extra: Partial<Route> = {}, custom?: Upstream['custom']): Upstream => ({
  route: route(host, extra),
  endpoint: { protocol: 'openai-chat', baseUrl: `https://${host}/v1`, auth: { type: 'bearer' } },
  apiKey: async () => 'provider-key',
  ...(custom ? { custom } : {}),
});

async function setup(
  upstreams: Upstream[],
  tokenOverrides: Partial<ToolToken> = {},
  extra: Partial<GatewayOptions> = {},
) {
  const token = generateToolToken();
  const stored: ToolToken = {
    tool: 'claude-code',
    profile: 'coding',
    scopes: ['gateway'],
    ...tokenOverrides,
  };
  const hash = await hashToken(token);
  const usage: UsageEntry[] = [];
  const health = new MemoryHealthStore();
  const handler = createGateway({
    port: PORT,
    adminToken: ADMIN,
    tokens: { lookup: async (h) => (h === hash ? stored : undefined) },
    resolver: {
      resolve: async () => ({ upstreams, policy: { strategy: 'ordered' } }),
      models: async () => ['codefree/coding', 'sonnet'],
    },
    health,
    usage: { record: (e) => void usage.push(e) },
    fetch: fixtureFetch as typeof fetch,
    local: {
      status: async () => ({ version: '0.0.0-test' }),
      reload: async () => {},
      listTokens: async () => [{ id: 't1', tool: 'claude-code' }],
      revokeToken: async (id) => id === 't1',
    },
    ...extra,
  });
  const call = (
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    handler(
      new Request(`${BASE}${path}`, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: {
          host: `127.0.0.1:${PORT}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
  return { call, handler, token, usage, health };
}

const chatBody = (extra: object = {}) => ({
  model: 'codefree/coding',
  messages: [{ role: 'user', content: 'Hi' }],
  ...extra,
});
const anthropicBody = (extra: object = {}) => ({
  model: 'sonnet',
  max_tokens: 100,
  messages: [{ role: 'user', content: 'Hi' }],
  ...extra,
});

describe('gateway guards', () => {
  it('answers only to loopback Host names (DNS rebinding)', async () => {
    const { call } = await setup([upstream('ok.example')]);
    expect((await call('/v1/models', { headers: { host: 'evil.example:4141' } })).status).toBe(403);
    expect((await call('/v1/models', { headers: { host: `localhost:${PORT}` } })).status).toBe(200);
    expect((await call('/v1/models', { headers: { host: `[::1]:${PORT}` } })).status).toBe(200);
    expect((await call('/v1/models', { headers: { host: '127.0.0.1:9999' } })).status).toBe(403);
  });

  it('refuses browser origins unless they were allowed, and never answers CORS with a wildcard', async () => {
    const { call } = await setup([upstream('ok.example')]);
    expect((await call('/v1/models', { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    const paired = await setup([upstream('ok.example')], {}, { allowedOrigins: ['https://app.example'] });
    const preflight = await paired.call('/v1/chat/completions', {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://app.example');
    // A page gets CORS answers, but only a token paired with that page works from it (pairing.test.ts).
    const unpaired = await paired.call('/v1/models', { headers: { origin: 'https://app.example' } });
    expect(unpaired.status).toBe(403);
    expect(unpaired.headers.get('access-control-allow-origin')).toBe('https://app.example');
    const bound = await setup(
      [upstream('ok.example')],
      { origin: 'https://app.example' },
      { allowedOrigins: ['https://app.example'] },
    );
    const ok = await bound.call('/v1/models', { headers: { origin: 'https://app.example' } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://app.example');
  });

  it('requires a valid, unrevoked tool token with the gateway scope, and errors in the client format', async () => {
    const { call } = await setup([upstream('ok.example')]);
    const missing = await call('/v1/chat/completions', { body: chatBody(), headers: { authorization: '' } });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: { type: 'authentication_error' } });
    const anthropic = await call('/v1/messages', {
      body: anthropicBody(),
      headers: { authorization: 'Bearer cfk_wrong' },
    });
    expect(anthropic.status).toBe(401);
    expect(await anthropic.json()).toMatchObject({ type: 'error', error: { type: 'authentication_error' } });
    const revoked = await setup([upstream('ok.example')], { revokedAt: 1 });
    expect((await revoked.call('/v1/models')).status).toBe(401);
    const noScope = await setup([upstream('ok.example')], { scopes: [] });
    expect((await noScope.call('/v1/models')).status).toBe(403);
  });

  it('reads tokens from Authorization or x-api-key, and compares the admin token in constant time', () => {
    expect(tokenFromHeaders(new Headers({ 'x-api-key': 'cfk_abc' }))).toBe('cfk_abc');
    expect(tokenFromHeaders(new Headers({ authorization: 'Bearer cfk_abc' }))).toBe('cfk_abc');
    expect(tokenFromHeaders(new Headers({ authorization: 'Bearer sk-not-ours' }))).toBeUndefined();
    expect(generateToolToken()).toMatch(/^cfk_[A-Za-z0-9_-]{43}$/);
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
  });
});

describe('gateway requests', () => {
  it('serves OpenAI Chat, names the route, and logs usage', async () => {
    const { call, usage } = await setup([upstream('ok.example')]);
    const res = await call('/v1/chat/completions', { body: chatBody() });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe('ok/fixture-model');
    const body = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    expect(body.choices[0]?.message.content).toBe('Hello from ok.example (fixture-model)');
    expect(usage).toMatchObject([{ tool: 'claude-code', provider: 'ok', inputTokens: 5, outputTokens: 2 }]);
  });

  it('translates an Anthropic streaming request to an OpenAI provider, event by event', async () => {
    const { call } = await setup([upstream('ok.example')]);
    const res = await call('/v1/messages', { body: anthropicBody({ stream: true }) });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const text = await res.text();
    for (const event of ['message_start', 'content_block_delta', 'message_delta', 'message_stop']) {
      expect(text).toContain(`event: ${event}`);
    }
    expect(text).toContain('"Hel"');
  });

  it('fails over on a rate limit, says so in the route header, and parks the limited route', async () => {
    const { call, usage, health } = await setup([upstream('limited.example'), upstream('ok.example')]);
    const res = await call('/v1/chat/completions', { body: chatBody() });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe('ok/fixture-model; fallbacks=limited/fixture-model');
    expect(usage.map((u) => [u.provider, u.errorKind])).toEqual([
      ['limited', 'rate_limited'],
      ['ok', undefined],
    ]);
    expect(health.availableAt(route('limited.example'), Date.now())).toBeGreaterThan(Date.now() + 25_000);
  });

  it('names the gap when no route fits, and reports rate limits when every route is limited', async () => {
    const tools = [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }];
    const noTools = await setup([upstream('ok.example', { tools: false })]);
    const gap = await noTools.call('/v1/chat/completions', { body: chatBody({ tools }) });
    expect(gap.status).toBe(400);
    expect(((await gap.json()) as { error: { message: string } }).error.message).toContain(
      'lacks tool calling',
    );
    const limited = await setup([upstream('limited.example')]);
    const res = await limited.call('/v1/chat/completions', { body: chatBody() });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: { type: 'rate_limit_error' } });
  });

  it('blocks custom endpoints that point at metadata or private addresses, and moves on', async () => {
    const metadata: Upstream = {
      ...upstream('ok.example'),
      route: route('meta.example'),
      endpoint: { protocol: 'openai-chat', baseUrl: 'http://169.254.169.254/v1', auth: { type: 'bearer' } },
      custom: { allowPrivate: true },
    };
    const { call } = await setup([metadata, upstream('ok.example')]);
    const res = await call('/v1/chat/completions', { body: chatBody() });
    expect(res.headers.get('x-codefree-route')).toBe('ok/fixture-model; fallbacks=meta/fixture-model');
  });

  it('recovers a tool call the model wrote as text', async () => {
    const tools = [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } }];
    const { call } = await setup([upstream('text.example')]);
    const res = await call('/v1/chat/completions', { body: chatBody({ tools }) });
    const body = (await res.json()) as {
      choices: Array<{
        finish_reason: string;
        message: { tool_calls?: Array<{ function: { name: string; arguments: string } }> };
      }>;
    };
    expect(body.choices[0]?.finish_reason).toBe('tool_calls');
    expect(body.choices[0]?.message.tool_calls?.[0]?.function).toEqual({
      name: 'get_weather',
      arguments: '{"city":"Paris"}',
    });
  });

  it('keeps a slow stream alive with SSE comments', async () => {
    const { call } = await setup([upstream('slow.example')], {}, { keepAliveMs: 20 });
    const text = await (await call('/v1/chat/completions', { body: chatBody({ stream: true }) })).text();
    expect(text).toContain(': keep-alive');
    expect(text).toContain('[DONE]');
  });

  it('lists models, counts tokens, and rejects bad JSON', async () => {
    const { call } = await setup([upstream('ok.example')]);
    const models = (await (await call('/v1/models')).json()) as { data: Array<{ id: string }> };
    expect(models.data.map((m) => m.id)).toEqual(['codefree/coding', 'sonnet']);
    const count = await call('/v1/messages/count_tokens', { body: anthropicBody() });
    expect(await count.json()).toEqual({ input_tokens: 1 });
    const bad = await call('/v1/chat/completions', { method: 'POST', headers: {}, body: undefined });
    expect(bad.status).toBe(400);
    expect((await call('/v1/nope', { body: {} })).status).toBe(404);
  });

  it('opens /local/* only with the admin token', async () => {
    const { call } = await setup([upstream('ok.example')]);
    expect((await call('/local/status')).status).toBe(401);
    const status = await call('/local/status', { headers: { authorization: `Bearer ${ADMIN}` } });
    expect(await status.json()).toEqual({ status: 'ok', version: '0.0.0-test' });
    const revoke = await call('/local/tokens/revoke', {
      body: { id: 't1' },
      headers: { authorization: `Bearer ${ADMIN}` },
    });
    expect(await revoke.json()).toEqual({ revoked: true });
  });
});

describe('url guard', () => {
  it.each([
    ['8.8.8.8', 'public'],
    ['127.0.0.1', 'loopback'],
    ['10.1.2.3', 'private'],
    ['172.20.0.1', 'private'],
    ['192.168.1.5', 'private'],
    ['100.64.0.1', 'private'],
    ['169.254.10.10', 'link-local'],
    ['169.254.169.254', 'metadata'],
    ['0.0.0.0', 'unspecified'],
    ['::1', 'loopback'],
    ['[fd00:ec2::254]', 'metadata'],
    ['fc00::1', 'private'],
    ['fe80::1', 'link-local'],
    ['::ffff:10.0.0.1', 'private'],
    ['2001:4860:4860::8888', 'public'],
    ['example.com', 'invalid'],
  ] as const)('%s is %s', (address, kind) => expect(classifyAddress(address)).toBe(kind));

  it('allows public endpoints, and private ones only when the user added them as local', async () => {
    await expect(
      assertUrlAllowed('https://api.example.com/v1', { allowPrivate: false }),
    ).resolves.toBeUndefined();
    await expect(assertUrlAllowed('http://localhost:11434/v1', { allowPrivate: false })).rejects.toThrow(
      /local endpoint/,
    );
    await expect(
      assertUrlAllowed('http://localhost:11434/v1', { allowPrivate: true }),
    ).resolves.toBeUndefined();
    await expect(assertUrlAllowed('http://169.254.169.254/latest', { allowPrivate: true })).rejects.toThrow(
      /blocked/,
    );
    await expect(assertUrlAllowed('file:///etc/passwd', { allowPrivate: true })).rejects.toThrow(
      /http and https/,
    );
    await expect(assertUrlAllowed('https://user:pw@api.example.com', { allowPrivate: true })).rejects.toThrow(
      /credentials/,
    );
    const resolve = async () => ['10.0.0.7'];
    await expect(
      assertUrlAllowed('https://rebind.example', { allowPrivate: false, resolve }),
    ).rejects.toThrow(/private/);
  });
});
