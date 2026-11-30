// SPDX-License-Identifier: Apache-2.0
// Fill in the middle (doc/04-gateway.md, /v1/completions): OpenAI's completions request checked, and each provider
// style asked the way it expects, with the provider's auth: a `suffix` on /completions, Mistral's /fim/completions
// (answered like a chat completion) and DeepSeek's /beta/completions.
import { describe, expect, it } from 'vitest';
import {
  buildFimResponse,
  buildFimStream,
  estimateFimTokens,
  fillInMiddle,
  type ProviderEndpoint,
  parseFimRequest,
} from '../src/index.js';
import { replay } from './replay.js';

const request = {
  model: 'm',
  prompt: 'def add(a, b):\n    return ',
  suffix: '\n\nprint(add(1, 2))',
  maxTokens: 32,
};
const sent = { model: 'm', prompt: request.prompt, suffix: request.suffix, max_tokens: 32, stream: false };
const text = (body: object) => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const usage = { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 };

describe('completions requests', () => {
  it('accepts the OpenAI shape', () => {
    expect(
      parseFimRequest({
        model: 'm',
        prompt: 'a',
        suffix: 'b',
        max_tokens: 64,
        temperature: 0.2,
        top_p: 0.9,
        stop: '\n\n',
        stream: true,
      }),
    ).toEqual({
      model: 'm',
      prompt: 'a',
      suffix: 'b',
      maxTokens: 64,
      temperature: 0.2,
      topP: 0.9,
      stop: ['\n\n'],
      stream: true,
    });
    expect(parseFimRequest({ prompt: '', suffix: null })).toEqual({ model: '', prompt: '' });
    expect(estimateFimTokens({ model: 'm', prompt: 'abcd', suffix: 'efgh' })).toBe(2);
  });

  it('refuses what it can’t send on', () => {
    const cases: Array<[unknown, RegExp]> = [
      [[], /JSON object/],
      [{ model: 'm' }, /prompt/],
      [{ model: 'm', prompt: ['a', 'b'] }, /prompt/],
      [{ model: 'm', prompt: 'a', suffix: 1 }, /suffix/],
      [{ model: 'm', prompt: 'a', max_tokens: 0 }, /max_tokens/],
      [{ model: 'm', prompt: 'a', temperature: 3 }, /temperature/],
      [{ model: 'm', prompt: 'a', stop: [1] }, /stop/],
    ];
    for (const [body, error] of cases)
      expect(() => parseFimRequest(body), JSON.stringify(body)).toThrow(error);
  });
});

describe('fillInMiddle', () => {
  it('asks an OpenAI-compatible server with a suffix', async () => {
    const ollama: ProviderEndpoint = {
      protocol: 'openai-chat',
      baseUrl: 'http://localhost:11434/v1',
      auth: { type: 'none' },
    };
    const r = replay({
      request: { method: 'POST', url: 'http://localhost:11434/v1/completions', body: sent },
      response: text({ model: 'm', choices: [{ index: 0, text: 'a + b', finish_reason: 'stop' }], usage }),
    });
    expect(await fillInMiddle(ollama, 'suffix', request, { fetch: r.fetch })).toEqual({
      model: 'm',
      text: 'a + b',
      finishReason: 'stop',
      usage: { inputTokens: 12, outputTokens: 3 },
    });
  });

  it('asks Mistral on /fim/completions and reads the chat-shaped answer', async () => {
    const codestral: ProviderEndpoint = {
      protocol: 'openai-chat',
      baseUrl: 'https://codestral.mistral.ai/v1',
      auth: { type: 'bearer' },
    };
    const r = replay({
      request: {
        method: 'POST',
        url: 'https://codestral.mistral.ai/v1/fim/completions',
        headers: { authorization: 'Bearer cs-key' },
        body: sent,
      },
      response: text({
        model: 'codestral-latest',
        choices: [{ index: 0, message: { role: 'assistant', content: 'a + b' }, finish_reason: 'length' }],
        usage,
      }),
    });
    expect(
      await fillInMiddle(codestral, 'mistral', request, { apiKey: 'cs-key', fetch: r.fetch }),
    ).toMatchObject({
      model: 'codestral-latest',
      text: 'a + b',
      finishReason: 'length',
    });
  });

  it('asks DeepSeek on /beta/completions, off the origin', async () => {
    const deepseek: ProviderEndpoint = {
      protocol: 'openai-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      auth: { type: 'bearer' },
    };
    const r = replay({
      request: { method: 'POST', url: 'https://api.deepseek.com/beta/completions', body: sent },
      response: text({ choices: [{ index: 0, text: 'a + b', finish_reason: 'stop' }], usage }),
    });
    expect((await fillInMiddle(deepseek, 'deepseek', request, { apiKey: 'k', fetch: r.fetch })).text).toBe(
      'a + b',
    );
  });

  it('fails clearly without a key, on a provider error, or on an answer with no text', async () => {
    const endpoint: ProviderEndpoint = {
      protocol: 'openai-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      auth: { type: 'bearer' },
    };
    await expect(fillInMiddle(endpoint, 'deepseek', request)).rejects.toMatchObject({ kind: 'auth' });
    const odd = replay({
      request: { method: 'POST', url: 'https://api.deepseek.com/beta/completions' },
      response: text({ choices: [{ index: 0 }] }),
    });
    await expect(
      fillInMiddle(endpoint, 'deepseek', request, { apiKey: 'k', fetch: odd.fetch }),
    ).rejects.toThrow(/unexpected shape/);
  });
});

describe('the OpenAI answer', () => {
  const answer = {
    model: 'm',
    text: 'a + b',
    finishReason: 'stop' as const,
    usage: { inputTokens: 12, outputTokens: 3 },
  };

  it('is a text_completion, or one event and [DONE] when streamed', () => {
    expect(buildFimResponse(answer, 'm', 'cmpl-1', 1700000000)).toEqual({
      id: 'cmpl-1',
      object: 'text_completion',
      created: 1700000000,
      model: 'm',
      choices: [{ index: 0, text: 'a + b', logprobs: null, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    });
    const events = buildFimStream(answer, 'm', 'cmpl-1', 1700000000).split('\n\n').filter(Boolean);
    expect(events).toHaveLength(2);
    expect(JSON.parse(events[0]?.replace(/^data: /, '') ?? '{}')).toMatchObject({
      choices: [{ text: 'a + b' }],
    });
    expect(events[1]).toBe('data: [DONE]');
  });
});
