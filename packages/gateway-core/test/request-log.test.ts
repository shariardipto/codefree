// SPDX-License-Identifier: Apache-2.0
// The request log's entries (ADR-051; doc/04-gateway.md, usage): each attempt that failed over, then the last one
// with the route taken and the status sent back; every attempt when all of them fail; and prompt text only when the
// device keeps it.
import { describe, expect, it } from 'vitest';
import { MemoryHealthStore } from '../src/index.js';
import {
  createGateway,
  generateToolToken,
  hashToken,
  type Upstream,
  type UsageEntry,
} from '../src/server/index.js';

const PORT = 4141;

/** `busy` answers 429 with a message; `ok` answers. */
async function providers(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const body = (await req.json()) as { model: string };
  if (req.url.startsWith('https://busy.'))
    return Response.json({ error: { message: 'Slow down, please.' } }, { status: 429 });
  return Response.json({
    id: 'x',
    object: 'chat.completion',
    model: body.model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
  });
}

const upstream = (host: string, model: string): Upstream => ({
  route: { keyId: `key-${host}`, provider: host, model, contextWindow: 32_000 },
  endpoint: { protocol: 'openai-chat', baseUrl: `https://${host}.example/v1`, auth: { type: 'bearer' } },
  apiKey: async () => 'provider-key',
});

async function gateway(upstreams: Upstream[], keepPrompts = false) {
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
    usage: { record: (entry) => void usage.push(entry), keepPrompts: () => keepPrompts },
    fetch: providers as typeof fetch,
  });
  const chat = (text: string) =>
    handler(
      new Request(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${PORT}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'codefree/coding',
          messages: [
            { role: 'user', content: 'earlier' },
            { role: 'assistant', content: 'ok' },
            { role: 'user', content: text },
          ],
        }),
      }),
    );
  return { chat, usage };
}

describe('the request log', () => {
  it('logs the attempt that failed over with its error, then the answer with its route and status', async () => {
    const { chat, usage } = await gateway([upstream('busy', 'm1'), upstream('ok', 'm2')]);
    expect((await chat('hello')).status).toBe(200);
    expect(usage).toEqual([
      expect.objectContaining({
        tool: 'editor',
        requested: 'codefree/coding',
        provider: 'busy',
        model: 'm1',
        errorKind: 'rate_limited',
        error: expect.stringContaining('Slow down'),
      }),
      expect.objectContaining({
        requested: 'codefree/coding',
        provider: 'ok',
        model: 'm2',
        route: 'ok/m2; fallbacks=busy/m1',
        status: 200,
        inputTokens: 4,
        outputTokens: 1,
      }),
    ]);
    expect(usage[0]).not.toHaveProperty('status');
    expect(usage.some((u) => 'prompt' in u)).toBe(false);
  });

  it('logs every attempt, and the status sent back, when every route fails', async () => {
    const { chat, usage } = await gateway([upstream('busy', 'm1')]);
    expect((await chat('hello')).status).toBe(429);
    expect(usage).toEqual([
      expect.objectContaining({
        provider: 'busy',
        errorKind: 'rate_limited',
        error: expect.stringContaining('Slow down'),
        route: 'busy/m1',
        status: 429,
      }),
    ]);
  });

  it('keeps the last user message only when the device keeps prompts', async () => {
    const { chat, usage } = await gateway([upstream('ok', 'm2')], true);
    await chat('x'.repeat(2500));
    expect(usage.at(-1)?.prompt).toBe('x'.repeat(2000));
  });
});
