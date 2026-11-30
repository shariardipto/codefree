// SPDX-License-Identifier: Apache-2.0
// Media endpoints through the gateway (doc/04-gateway.md), against fixture providers: OpenAI SDK requests for images,
// speech and transcriptions work unchanged and go only to media models of their kind; chat never goes to one; and a
// request no route fits gets an error that names the gap.
import { describe, expect, it } from 'vitest';
import { MemoryHealthStore, type Route } from '../src/index.js';
import { createGateway, generateToolToken, hashToken, type Upstream } from '../src/server/index.js';

const PORT = 4141;
const AUDIO = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
const asked: Array<{ path: string; model: unknown }> = [];

async function providers(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const path = new URL(req.url).pathname;
  if (path.endsWith('/audio/transcriptions')) {
    const form = await req.formData();
    asked.push({ path, model: form.get('model') });
    return Response.json({ text: `heard ${(form.get('file') as File).name}` });
  }
  const body = (await req.json()) as Record<string, unknown>;
  asked.push({ path, model: body.model });
  if (path.endsWith('/audio/speech'))
    return new Response(AUDIO, { headers: { 'content-type': 'audio/mpeg' } });
  if (path.endsWith('/images/generations'))
    return Response.json({ created: 1, data: [{ b64_json: 'aGk=' }] });
  return Response.json({
    id: 'c1',
    object: 'chat.completion',
    created: 1,
    model: body.model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

const upstream = (model: string, extra: Partial<Route> = {}): Upstream => ({
  route: { keyId: `key-${model}`, provider: 'openai', model, contextWindow: 128_000, ...extra },
  endpoint: { protocol: 'openai-chat', baseUrl: 'https://api.openai.example/v1', auth: { type: 'bearer' } },
  apiKey: async () => 'provider-key',
});
const ALL = [
  upstream('gpt-chat', { tools: true }),
  upstream('gpt-image-1', { media: 'image' }),
  upstream('tts-1', { media: 'speech' }),
  upstream('whisper-1', { media: 'transcription' }),
];

async function gateway(upstreams: Upstream[] = ALL) {
  const token = generateToolToken();
  const hash = await hashToken(token);
  const handler = createGateway({
    port: PORT,
    adminToken: 'admin',
    tokens: {
      lookup: async (h) => (h === hash ? { tool: 'app', profile: null, scopes: ['gateway'] } : undefined),
    },
    resolver: {
      resolve: async () => ({ upstreams, policy: { strategy: 'ordered' } }),
      models: async () => [],
    },
    health: new MemoryHealthStore(),
    fetch: providers as typeof fetch,
  });
  const headers = {
    host: `127.0.0.1:${PORT}`,
    authorization: `Bearer ${token}`,
    'user-agent': 'OpenAI/JS 5.0.0',
  };
  const json = (path: string, body: object) =>
    handler(
      new Request(`http://127.0.0.1:${PORT}${path}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const form = (path: string, body: FormData) =>
    handler(new Request(`http://127.0.0.1:${PORT}${path}`, { method: 'POST', headers, body }));
  return { json, form };
}

describe('media endpoints', () => {
  it('makes an image on an image model, as the OpenAI SDK asks', async () => {
    asked.length = 0;
    const { json } = await gateway();
    const res = await json('/v1/images/generations', {
      model: 'codefree/media',
      prompt: 'a lighthouse',
      size: '1024x1024',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe('openai/gpt-image-1');
    expect(await res.json()).toEqual({ created: 1, data: [{ b64_json: 'aGk=' }] });
    expect(asked).toEqual([{ path: '/v1/images/generations', model: 'gpt-image-1' }]);
  });

  it('speaks on a speech model, and passes the audio back as bytes', async () => {
    asked.length = 0;
    const { json } = await gateway();
    const res = await json('/v1/audio/speech', { model: 'codefree/media', voice: 'alloy', input: 'Hello' });
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(AUDIO);
    expect(asked).toEqual([{ path: '/v1/audio/speech', model: 'tts-1' }]);
  });

  it('transcribes an uploaded file on a transcription model', async () => {
    asked.length = 0;
    const { form } = await gateway();
    const body = new FormData();
    body.append('file', new Blob([AUDIO], { type: 'audio/mpeg' }), 'hello.mp3');
    body.append('model', 'codefree/media');
    const res = await form('/v1/audio/transcriptions', body);
    expect(await res.json()).toEqual({ text: 'heard hello.mp3' });
    expect(asked).toEqual([{ path: '/v1/audio/transcriptions', model: 'whisper-1' }]);
  });

  it('keeps chat off media models, and names the gap when no model of the kind fits', async () => {
    asked.length = 0;
    const { json } = await gateway();
    const chat = await json('/v1/chat/completions', {
      model: 'codefree/media',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(chat.headers.get('x-codefree-route')).toBe('openai/gpt-chat');

    const chatOnly = await gateway([upstream('gpt-chat'), upstream('whisper-1', { media: 'transcription' })]);
    const image = await chatOnly.json('/v1/images/generations', { model: 'm', prompt: 'a lighthouse' });
    expect(image.status).toBe(400);
    expect(await image.json()).toMatchObject({
      error: { message: "No route fits this request: 2 don't make images." },
    });
    const mediaOnly = await gateway([upstream('tts-1', { media: 'speech' })]);
    const talk = await mediaOnly.json('/v1/chat/completions', {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(await talk.json()).toMatchObject({
      error: { message: 'No route fits this request: 1 is a media model.' },
    });
  });

  it('refuses a malformed request before any provider is asked', async () => {
    asked.length = 0;
    const { json, form } = await gateway();
    expect((await json('/v1/images/generations', { model: 'm' })).status).toBe(400);
    expect((await json('/v1/audio/speech', { model: 'm', input: 'hi' })).status).toBe(400);
    expect((await json('/v1/audio/transcriptions', { model: 'm' })).status).toBe(400);
    expect((await form('/v1/audio/transcriptions', new FormData())).status).toBe(400);
    expect(asked).toEqual([]);
  });
});
