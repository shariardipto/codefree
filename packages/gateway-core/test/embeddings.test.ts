// SPDX-License-Identifier: Apache-2.0
// /v1/embeddings through the gateway (doc/04-gateway.md), against fixture providers: an OpenAI SDK request works
// unchanged (base64 by default), only embedding models serve it and they serve nothing else, a failing route fails
// over, and a request no route fits gets an error that names the gap.
import { floatsToBase64 } from '@codefree/adapters';
import { describe, expect, it } from 'vitest';
import { MemoryHealthStore, type Route } from '../src/index.js';
import {
  createGateway,
  generateToolToken,
  hashToken,
  type Upstream,
  type UsageEntry,
} from '../src/server/index.js';

const PORT = 4141;
const BASE = `http://127.0.0.1:${PORT}`;
const VECTOR = [0.5, -0.25, 1, 0];

/** Fixture providers by host: `embed` answers embeddings (floats), `busy` is rate-limited, `chat` only chats. */
const sent: Array<{ host: string; path: string; body: Record<string, unknown> }> = [];
async function providers(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  const body = (await req.json()) as Record<string, unknown>;
  sent.push({ host: url.hostname, path: url.pathname, body });
  if (url.hostname === 'busy.example')
    return Response.json({ error: { message: 'Rate limit reached. Try again in 30s.' } }, { status: 429 });
  if (url.pathname.endsWith('/embeddings')) {
    const inputs = Array.isArray(body.input) && typeof body.input[0] !== 'number' ? body.input : [body.input];
    return Response.json({
      object: 'list',
      data: inputs.map((_, index) => ({ object: 'embedding', index, embedding: VECTOR })),
      model: body.model,
      usage: { prompt_tokens: 5, total_tokens: 5 },
    });
  }
  return Response.json({
    id: 'c1',
    object: 'chat.completion',
    created: 1,
    model: body.model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

const upstream = (host: string, model: string, extra: Partial<Route> = {}): Upstream => ({
  route: {
    keyId: `key-${host}-${model}`,
    provider: host.split('.')[0] ?? host,
    model,
    contextWindow: 8_191,
    ...extra,
  },
  endpoint: { protocol: 'openai-chat', baseUrl: `https://${host}/v1`, auth: { type: 'bearer' } },
  apiKey: async () => 'provider-key',
});
const embedding = (host: string, model = 'text-embedding-3-small') =>
  upstream(host, model, { embedding: true, dimensions: 1536 });
const chat = (host: string) => upstream(host, 'chat-model', { contextWindow: 128_000, tools: true });

async function gateway(upstreams: Upstream[]) {
  const token = generateToolToken();
  const hash = await hashToken(token);
  const usage: UsageEntry[] = [];
  const handler = createGateway({
    port: PORT,
    adminToken: 'admin',
    tokens: {
      lookup: async (h) => (h === hash ? { tool: 'indexer', profile: null, scopes: ['gateway'] } : undefined),
    },
    resolver: {
      resolve: async () => ({ upstreams, policy: { strategy: 'ordered' } }),
      models: async () => [],
    },
    health: new MemoryHealthStore(),
    usage: { record: (entry) => void usage.push(entry) },
    fetch: providers as typeof fetch,
  });
  /** What the OpenAI SDK sends for `client.embeddings.create({ model, input })`. */
  const sdk = (body: object, path = '/v1/embeddings') =>
    handler(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${PORT}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
          'user-agent': 'OpenAI/JS 5.0.0',
          'x-stainless-lang': 'js',
          'x-stainless-retry-count': '0',
        },
        body: JSON.stringify(body),
      }),
    );
  return { sdk, usage };
}

describe('/v1/embeddings', () => {
  it('answers an OpenAI SDK request unchanged: base64 by default, decoded by the SDK', async () => {
    sent.length = 0;
    const { sdk, usage } = await gateway([chat('chat.example'), embedding('embed.example')]);
    const res = await sdk({
      model: 'text-embedding-3-small',
      input: 'The food was delicious',
      encoding_format: 'base64',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe('embed/text-embedding-3-small');
    expect(await res.json()).toEqual({
      object: 'list',
      data: [{ object: 'embedding', index: 0, embedding: floatsToBase64(VECTOR) }],
      model: 'text-embedding-3-small',
      usage: { prompt_tokens: 5, total_tokens: 5 },
    });
    // Only the embedding model was asked, with the provider's own model id and the client's format.
    expect(sent).toEqual([
      {
        host: 'embed.example',
        path: '/v1/embeddings',
        body: { model: 'text-embedding-3-small', input: 'The food was delicious', encoding_format: 'base64' },
      },
    ]);
    expect(usage).toEqual([
      expect.objectContaining({ tool: 'indexer', provider: 'embed', inputTokens: 5, outputTokens: 0 }),
    ]);
  });

  it('gives floats when asked, for every input in order', async () => {
    const { sdk } = await gateway([embedding('embed.example')]);
    const res = await sdk({ model: 'codefree/embed', input: ['a', 'b', 'c'], encoding_format: 'float' });
    const body = (await res.json()) as { data: Array<{ index: number; embedding: number[] }> };
    expect(body.data.map((d) => [d.index, d.embedding])).toEqual([
      [0, VECTOR],
      [1, VECTOR],
      [2, VECTOR],
    ]);
  });

  it('fails over to the next embedding route', async () => {
    sent.length = 0;
    const { sdk } = await gateway([embedding('busy.example'), embedding('embed.example')]);
    const res = await sdk({ model: 'text-embedding-3-small', input: 'hi' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe(
      'embed/text-embedding-3-small; fallbacks=busy/text-embedding-3-small',
    );
    expect(sent.map((s) => s.host)).toEqual(['busy.example', 'embed.example']);
  });

  it('names the gap when no embedding model fits, and keeps embedding models out of chat', async () => {
    const { sdk } = await gateway([chat('chat.example')]);
    const res = await sdk({ model: 'chat-model', input: 'hi' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { message: 'No route fits this request: 1 is not an embedding model.' },
    });

    const embeddingsOnly = await gateway([embedding('embed.example')]);
    const chatRes = await embeddingsOnly.sdk(
      { model: 'text-embedding-3-small', messages: [{ role: 'user', content: 'hi' }] },
      '/v1/chat/completions',
    );
    expect(chatRes.status).toBe(400);
    expect(await chatRes.json()).toMatchObject({
      error: { message: 'No route fits this request: 1 is an embedding model.' },
    });
  });

  it('refuses a malformed request before any provider is asked', async () => {
    sent.length = 0;
    const { sdk } = await gateway([embedding('embed.example')]);
    for (const body of [
      { model: 'm' },
      { model: 'm', input: [] },
      { model: 'm', input: 'x', encoding_format: 'int8' },
    ]) {
      const res = await sdk(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { type: 'invalid_request_error' } });
    }
    expect(sent).toEqual([]);
  });
});
