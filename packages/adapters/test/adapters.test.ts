// SPDX-License-Identifier: Apache-2.0
import type { CanonicalRequest, StreamEvent } from '@codefree/canonical';
import { collectStream } from '@codefree/canonical';
import { describe, expect, it } from 'vitest';
import {
  applyQuirks,
  complete,
  listModels,
  type ProviderEndpoint,
  ProviderError,
  stream,
} from '../src/index.js';
import { replay } from './replay.js';

const groq: ProviderEndpoint = {
  protocol: 'openai-chat',
  baseUrl: 'https://api.groq.com/openai/v1/',
  auth: { type: 'bearer' },
};
const anthropic: ProviderEndpoint = {
  protocol: 'anthropic-messages',
  baseUrl: 'https://api.anthropic.com/v1',
  auth: { type: 'header', name: 'x-api-key' },
};
const openai: ProviderEndpoint = {
  protocol: 'openai-responses',
  baseUrl: 'https://api.openai.com/v1',
  auth: { type: 'bearer' },
};
const gemini: ProviderEndpoint = {
  protocol: 'openai-chat',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  auth: { type: 'query', name: 'key' },
};

const req: CanonicalRequest = {
  model: 'm1',
  system: [{ type: 'text', text: 'Be brief.' }],
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
  maxOutputTokens: 64,
  stream: false,
};

async function drain(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe('openai-chat adapter', () => {
  it('sends a Chat Completions request with bearer auth and parses the reply', async () => {
    const r = replay({
      request: {
        method: 'POST',
        url: 'https://api.groq.com/openai/v1/chat/completions',
        headers: {
          authorization: 'Bearer gsk_test',
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: {
          model: 'm1',
          messages: [
            { role: 'system', content: 'Be brief.' },
            { role: 'user', content: 'Hi' },
          ],
          max_tokens: 64,
        },
      },
      response: {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'c1',
          created: 1,
          model: 'm1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Hello!' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
      },
    });
    const res = await complete(groq, req, { apiKey: 'gsk_test', fetch: r.fetch });
    expect(res.content).toEqual([{ type: 'text', text: 'Hello!' }]);
    expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 2 });
  });

  it('streams, and finishes cleanly even when the server omits [DONE]', async () => {
    const chunk = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: 'c2', created: 1, model: 'm1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const r = replay({
      request: {
        method: 'POST',
        url: 'https://api.groq.com/openai/v1/chat/completions',
        headers: { accept: 'text/event-stream' },
      },
      response: {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: chunk({ content: 'Hel' }) + chunk({ content: 'lo' }) + chunk({}, 'stop'),
      },
    });
    const events = await drain(stream(groq, { ...req, stream: true }, { apiKey: 'k', fetch: r.fetch }));
    expect(events.at(-1)).toMatchObject({ type: 'finish', stopReason: 'end_turn' });
    expect(collectStream(events).content).toEqual([{ type: 'text', text: 'Hello' }]);
    expect(r.sent[0]?.body).toMatchObject({ stream: true });
  });

  it('reports a truncated stream as an error event', async () => {
    const r = replay({
      request: { method: 'POST', url: 'https://api.anthropic.com/v1/messages' },
      response: {
        status: 200,
        body: 'event: message_start\ndata: {"type":"message_start","message":{"id":"m","model":"c","usage":{"input_tokens":1}}}\n\n',
      },
    });
    const events = await drain(stream(anthropic, { ...req, stream: true }, { apiKey: 'k', fetch: r.fetch }));
    expect(events.at(-1)).toEqual({
      type: 'error',
      error: { type: 'stream_truncated', message: 'Provider stream ended early' },
    });
  });

  it('puts the key in the query string when the manifest says so', async () => {
    const r = replay({
      request: {
        method: 'POST',
        url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions?key=AIzaTEST',
      },
      response: {
        status: 200,
        body: JSON.stringify({
          id: 'g',
          model: 'm1',
          choices: [{ index: 0, message: { content: 'ok' }, finish_reason: 'stop' }],
        }),
      },
    });
    await complete(gemini, req, { apiKey: 'AIzaTEST', fetch: r.fetch });
    expect(r.sent[0]?.headers.get('authorization')).toBeNull();
  });
});

describe('anthropic adapter', () => {
  it('uses x-api-key and anthropic-version, and parses a stream', async () => {
    const sse = [
      [
        'message_start',
        {
          type: 'message_start',
          message: { id: 'msg_1', model: 'claude-x', usage: { input_tokens: 3, output_tokens: 1 } },
        },
      ],
      [
        'content_block_start',
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ],
      [
        'content_block_delta',
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Yo' } },
      ],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      ],
      ['message_stop', { type: 'message_stop' }],
    ]
      .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
      .join('');
    const r = replay({
      request: {
        method: 'POST',
        url: 'https://api.anthropic.com/v1/messages',
        headers: { 'x-api-key': 'sk-ant-test', 'anthropic-version': '2023-06-01' },
        body: {
          model: 'm1',
          system: 'Be brief.',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
          max_tokens: 64,
          stream: true,
        },
      },
      response: { status: 200, body: sse },
    });
    const res = collectStream(
      await drain(stream(anthropic, { ...req, stream: true }, { apiKey: 'sk-ant-test', fetch: r.fetch })),
    );
    expect(res).toMatchObject({
      id: 'msg_1',
      content: [{ type: 'text', text: 'Yo' }],
      usage: { inputTokens: 3, outputTokens: 2 },
    });
  });
});

describe('openai-responses adapter', () => {
  it('posts to /responses with store=false', async () => {
    const r = replay({
      request: { method: 'POST', url: 'https://api.openai.com/v1/responses' },
      response: {
        status: 200,
        body: JSON.stringify({
          id: 'resp_1',
          created_at: 1,
          model: 'm1',
          status: 'completed',
          output: [
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi there' }] },
          ],
          usage: { input_tokens: 4, output_tokens: 2 },
        }),
      },
    });
    const res = await complete(openai, req, { apiKey: 'sk-test', fetch: r.fetch });
    expect(res.content).toEqual([{ type: 'text', text: 'Hi there' }]);
    expect(r.sent[0]?.body).toMatchObject({ instructions: 'Be brief.', store: false, max_output_tokens: 64 });
  });
});

describe('errors', () => {
  it('turns a 429 into a retryable rate-limit error with the stated back-off, without leaking the key', async () => {
    const r = replay({
      request: { method: 'POST', url: 'https://api.groq.com/openai/v1/chat/completions' },
      response: {
        status: 429,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          error: { message: 'Rate limit reached for key gsk_SECRETSECRETSECRET. Please try again in 1m26s.' },
        }),
      },
    });
    const err = await complete(groq, req, { apiKey: 'gsk_test', fetch: r.fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    const e = err as ProviderError;
    expect(e).toMatchObject({
      status: 429,
      kind: 'rate_limited',
      retryAfterMs: 86_000,
      retryElsewhere: true,
    });
    expect(e.message).not.toContain('SECRET');
  });

  it('classifies auth failures and network errors', async () => {
    const r = replay({
      request: { method: 'POST', url: 'https://api.groq.com/openai/v1/chat/completions' },
      response: { status: 401, body: 'nope' },
    });
    await expect(complete(groq, req, { apiKey: 'k', fetch: r.fetch })).rejects.toMatchObject({
      kind: 'auth',
      status: 401,
    });
    const broken = (async () => {
      throw new TypeError('connection refused');
    }) as unknown as typeof fetch;
    await expect(complete(groq, req, { apiKey: 'k', fetch: broken })).rejects.toMatchObject({
      kind: 'network',
    });
    await expect(complete(groq, req, { fetch: broken })).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('discovery and quirks', () => {
  it('lists models', async () => {
    const r = replay({
      request: {
        method: 'GET',
        url: 'https://api.anthropic.com/v1/models?limit=1000',
        headers: { 'x-api-key': 'k' },
      },
      response: {
        status: 200,
        body: JSON.stringify({ data: [{ id: 'claude-x', created_at: 'x' }, { nope: 1 }] }),
      },
    });
    expect(await listModels(anthropic, { apiKey: 'k', fetch: r.fetch })).toEqual([{ id: 'claude-x' }]);
  });

  it('applies named quirks and rejects unknown ones', () => {
    const body = {
      max_tokens: 5,
      parallel_tool_calls: true,
      tools: [{ type: 'function', function: { name: 'f', strict: true } }],
    };
    expect(applyQuirks(body, ['max_completion_tokens', 'no_parallel_tool_calls', 'no_strict_tools'])).toEqual(
      {
        max_completion_tokens: 5,
        tools: [{ type: 'function', function: { name: 'f' } }],
      },
    );
    expect(() => applyQuirks({}, ['teleport'])).toThrow(/unknown provider quirk/);
  });
});
