// SPDX-License-Identifier: Apache-2.0
// /v1/completions through the gateway (doc/04-gateway.md), against fixture providers: an OpenAI SDK request works
// unchanged, only models that fill in the middle serve it (in their provider's style), a client that streams gets
// the answer as one event, and a request no route fits gets an error that names the gap.
import type { FimStyle } from '@codefree/adapters';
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
const sent: Array<{ url: string; body: Record<string, unknown> }> = [];

/** Fixture providers: `local` answers /completions, `codestral` answers /fim/completions like a chat completion. */
async function providers(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const body = (await req.json()) as Record<string, unknown>;
  sent.push({ url: req.url, body });
  const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };
  if (req.url.endsWith('/fim/completions'))
    return Response.json({
      model: body.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'a + b' }, finish_reason: 'stop' }],
      usage,
    });
  return Response.json({
    model: body.model,
    choices: [{ index: 0, text: 'a + b', finish_reason: 'stop' }],
    usage,
  });
}

const upstream = (
  host: string,
  model: string,
  fimStyle?: FimStyle,
  extra: Partial<Route> = {},
): Upstream => ({
  route: {
    keyId: `key-${host}`,
    provider: host.split('.')[0] ?? host,
    model,
    contextWindow: 32_000,
    ...extra,
  },
  endpoint: { protocol: 'openai-chat', baseUrl: `https://${host}/v1`, auth: { type: 'bearer' } },
  apiKey: async () => 'provider-key',
  ...(fimStyle ? { fimStyle } : {}),
});

async function gateway(upstreams: Upstream[]) {
  const token = generateToolToken();
  const hash = await hashToken(token);
  const usage: UsageEntry[] = [];
  const handler = createGateway({
    port: PORT,
    adminToken: 'admin',
    tokens: {
      lookup: async (h) => (h === hash ? { tool: 'editor', profile: null, scopes: ['gateway'] } : undefined),
    },
    resolver: {
      resolve: async () => ({ upstreams, policy: { strategy: 'ordered' } }),
      models: async () => [],
    },
    health: new MemoryHealthStore(),
    usage: { record: (entry) => void usage.push(entry) },
    fetch: providers as typeof fetch,
  });
  /** What the OpenAI SDK sends for `client.completions.create({...})`. */
  const sdk = (body: object) =>
    handler(
      new Request(`http://127.0.0.1:${PORT}/v1/completions`, {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${PORT}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': 'OpenAI/JS 5.0.0',
        },
        body: JSON.stringify(body),
      }),
    );
  return { sdk, usage };
}

const fim = {
  model: 'codefree/autocomplete',
  prompt: 'def add(a, b):\n    return ',
  suffix: '\n',
  max_tokens: 16,
};

describe('/v1/completions', () => {
  it('fills in the middle on a FIM model, in its provider’s style, and answers like OpenAI', async () => {
    sent.length = 0;
    const { sdk, usage } = await gateway([
      upstream('chat.example', 'chat-model', undefined),
      upstream('codestral.example', 'codestral-latest', 'mistral', { fim: true }),
    ]);
    const res = await sdk(fim);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe('codestral/codestral-latest');
    expect(await res.json()).toMatchObject({
      object: 'text_completion',
      model: 'codestral-latest',
      choices: [{ index: 0, text: 'a + b', logprobs: null, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    });
    // Only the FIM model was asked, on its own endpoint.
    expect(sent).toEqual([
      {
        url: 'https://codestral.example/v1/fim/completions',
        body: { model: 'codestral-latest', prompt: fim.prompt, suffix: '\n', max_tokens: 16, stream: false },
      },
    ]);
    expect(usage).toEqual([
      expect.objectContaining({ provider: 'codestral', inputTokens: 10, outputTokens: 2 }),
    ]);
  });

  it('gives a client that streams the answer as one event, then [DONE]', async () => {
    const { sdk } = await gateway([upstream('local.example', 'qwen-coder', 'suffix', { fim: true })]);
    const res = await sdk({ ...fim, stream: true });
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const events = (await res.text()).split('\n\n').filter(Boolean);
    expect(events.at(-1)).toBe('data: [DONE]');
    expect(JSON.parse(events[0]?.replace(/^data: /, '') ?? '{}')).toMatchObject({
      object: 'text_completion',
      choices: [{ text: 'a + b' }],
    });
  });

  it('names the gap when no model can fill in the middle', async () => {
    sent.length = 0;
    const { sdk } = await gateway([upstream('chat.example', 'chat-model')]);
    const res = await sdk(fim);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { message: "No route fits this request: 1 can't fill in the middle." },
    });
    expect(sent).toEqual([]);
  });

  it('refuses a malformed request before any provider is asked', async () => {
    sent.length = 0;
    const { sdk } = await gateway([upstream('local.example', 'qwen-coder', 'suffix', { fim: true })]);
    for (const body of [
      { model: 'm' },
      { model: 'm', prompt: ['a'] },
      { model: 'm', prompt: 'a', max_tokens: -1 },
    ]) {
      const res = await sdk(body);
      expect(res.status).toBe(400);
    }
    expect(sent).toEqual([]);
  });
});
