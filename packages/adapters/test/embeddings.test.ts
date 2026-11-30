// SPDX-License-Identifier: Apache-2.0
// Embeddings (doc/04-gateway.md): the OpenAI request checked, POST {base}/embeddings on the OpenAI protocols with the
// provider's auth, vectors in input order, and float/base64 converted when the provider answers in the other form.
import { describe, expect, it } from 'vitest';
import {
  base64ToFloats,
  buildEmbeddingResponse,
  embed,
  estimateEmbeddingTokens,
  floatsToBase64,
  inputCount,
  MAX_EMBEDDING_INPUTS,
  type ProviderEndpoint,
  ProviderError,
  parseEmbeddingRequest,
} from '../src/index.js';
import { replay } from './replay.js';

const openai: ProviderEndpoint = {
  protocol: 'openai-responses',
  baseUrl: 'https://api.openai.com/v1/',
  auth: { type: 'bearer' },
};
const gemini: ProviderEndpoint = {
  protocol: 'openai-chat',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  auth: { type: 'query', name: 'key' },
};

/** Values float32 holds exactly, so base64 round trips compare equal. */
const V1 = [0.5, -0.25, 1, 0];
const V2 = [0.125, 2, -1, 0.75];
const answer = (data: Array<{ index: number; embedding: unknown }>) => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    object: 'list',
    data: data.map((d) => ({ object: 'embedding', ...d })),
    model: 'text-embedding-3-small',
    usage: { prompt_tokens: 7, total_tokens: 7 },
  }),
});

describe('embeddings requests', () => {
  it('accepts the OpenAI input forms', () => {
    expect(parseEmbeddingRequest({ model: 'm', input: 'hello' })).toEqual({ model: 'm', input: 'hello' });
    expect(
      parseEmbeddingRequest({
        model: 'm',
        input: ['a', 'b'],
        dimensions: 256,
        encoding_format: 'base64',
        user: 'u',
      }),
    ).toEqual({ model: 'm', input: ['a', 'b'], dimensions: 256, encodingFormat: 'base64', user: 'u' });
    expect(parseEmbeddingRequest({ input: [1, 2, 3] })).toEqual({ model: '', input: [1, 2, 3] });
    expect(parseEmbeddingRequest({ model: 'm', input: [[1, 2], [3]] }).input).toEqual([[1, 2], [3]]);
  });

  it('refuses anything else, saying what is wrong', () => {
    const cases: Array<[unknown, RegExp]> = [
      [null, /JSON object/],
      [{ model: 'm' }, /input/],
      [{ model: 'm', input: '' }, /input/],
      [{ model: 'm', input: [] }, /input/],
      [{ model: 'm', input: ['a', 1] }, /input/],
      [{ model: 'm', input: [1.5] }, /input/],
      [{ model: 'm', input: Array(MAX_EMBEDDING_INPUTS + 1).fill('a') }, /input/],
      [{ model: 'm', input: 'a', dimensions: 0 }, /dimensions/],
      [{ model: 'm', input: 'a', encoding_format: 'int8' }, /encoding_format/],
    ];
    for (const [body, error] of cases)
      expect(() => parseEmbeddingRequest(body), JSON.stringify(body)).toThrow(error);
  });

  it('counts inputs and estimates tokens', () => {
    expect(inputCount('abc')).toBe(1);
    expect(inputCount([1, 2, 3])).toBe(1);
    expect(inputCount(['a', 'b'])).toBe(2);
    expect(inputCount([[1], [2], [3]])).toBe(3);
    expect(estimateEmbeddingTokens('abcdefgh')).toBe(2);
    expect(estimateEmbeddingTokens([1, 2, 3])).toBe(3);
    expect(estimateEmbeddingTokens(['abcd', 'abcdefgh'])).toBe(3);
  });

  it('round-trips float32 vectors through base64', () => {
    expect(base64ToFloats(floatsToBase64(V1))).toEqual(V1);
    expect(floatsToBase64([1])).toBe('AACAPw=='); // 1.0f, little-endian
    expect(() => base64ToFloats('AAA=')).toThrow(/float32/);
  });
});

describe('embed', () => {
  it('posts to {base}/embeddings with the provider’s auth and returns vectors in input order', async () => {
    const r = replay({
      request: {
        method: 'POST',
        url: 'https://api.openai.com/v1/embeddings',
        headers: { authorization: 'Bearer sk-test' },
        body: { model: 'text-embedding-3-small', input: ['first', 'second'], dimensions: 4 },
      },
      response: answer([
        { index: 1, embedding: V2 },
        { index: 0, embedding: V1 },
      ]),
    });
    const res = await embed(
      openai,
      { model: 'text-embedding-3-small', input: ['first', 'second'], dimensions: 4 },
      { apiKey: 'sk-test', fetch: r.fetch },
    );
    expect(res).toEqual({
      model: 'text-embedding-3-small',
      data: [
        { index: 0, embedding: V1 },
        { index: 1, embedding: V2 },
      ],
      usage: { inputTokens: 7 },
    });
    expect(buildEmbeddingResponse(res, 'text-embedding-3-small')).toEqual({
      object: 'list',
      data: [
        { object: 'embedding', index: 0, embedding: V1 },
        { object: 'embedding', index: 1, embedding: V2 },
      ],
      model: 'text-embedding-3-small',
      usage: { prompt_tokens: 7, total_tokens: 7 },
    });
  });

  it('gives base64 when asked, even if the provider answers with floats, and floats the other way round', async () => {
    const asked = replay(
      {
        request: {
          method: 'POST',
          url: 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings?key=g-key',
          body: { model: 'gemini-embedding-001', input: 'hi', encoding_format: 'base64' },
        },
        response: answer([{ index: 0, embedding: V1 }]),
      },
      {
        request: {
          method: 'POST',
          url: 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings?key=g-key',
        },
        response: answer([{ index: 0, embedding: floatsToBase64(V2) }]),
      },
    );
    const base64 = await embed(
      gemini,
      { model: 'gemini-embedding-001', input: 'hi', encodingFormat: 'base64' },
      { apiKey: 'g-key', fetch: asked.fetch },
    );
    expect(base64.data[0]?.embedding).toBe(floatsToBase64(V1));
    const floats = await embed(
      gemini,
      { model: 'gemini-embedding-001', input: 'hi' },
      { apiKey: 'g-key', fetch: asked.fetch },
    );
    expect(floats.data[0]?.embedding).toEqual(V2);
  });

  it('fails clearly: no embeddings API, no key, a provider error, or a reply that is not vectors', async () => {
    const anthropic: ProviderEndpoint = {
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com/v1',
      auth: { type: 'header', name: 'x-api-key' },
    };
    await expect(embed(anthropic, { model: 'm', input: 'hi' }, { apiKey: 'k' })).rejects.toMatchObject({
      kind: 'invalid_request',
      message: 'This provider has no embeddings API.',
    });
    await expect(embed(openai, { model: 'm', input: 'hi' })).rejects.toMatchObject({ kind: 'auth' });
    const refused = replay({
      request: { method: 'POST', url: 'https://api.openai.com/v1/embeddings' },
      response: { status: 429, body: JSON.stringify({ error: { message: 'Rate limit reached.' } }) },
    });
    await expect(
      embed(openai, { model: 'm', input: 'hi' }, { apiKey: 'k', fetch: refused.fetch }),
    ).rejects.toBeInstanceOf(ProviderError);
    const odd = replay({
      request: { method: 'POST', url: 'https://api.openai.com/v1/embeddings' },
      response: answer([{ index: 0, embedding: 'not base64 floats!' }]),
    });
    await expect(
      embed(openai, { model: 'm', input: 'hi' }, { apiKey: 'k', fetch: odd.fetch }),
    ).rejects.toThrow();
  });
});
