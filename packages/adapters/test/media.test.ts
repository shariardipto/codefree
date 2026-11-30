// SPDX-License-Identifier: Apache-2.0
// Media endpoints (doc/04-gateway.md): images, speech and transcriptions go on to the provider as the client sent
// them, with the provider's model id and auth, and come back as they came: JSON, audio bytes or text.
import { describe, expect, it } from 'vitest';
import { checkMediaRequest, MAX_AUDIO_BYTES, type ProviderEndpoint, sendMedia } from '../src/index.js';

const openai: ProviderEndpoint = {
  protocol: 'openai-responses',
  baseUrl: 'https://api.openai.com/v1',
  auth: { type: 'bearer' },
};

/** A provider that records what it got and answers with `reply`. */
function provider(reply: () => Response) {
  const got: Array<{
    url: string;
    auth: string | null;
    type: string | null;
    json?: unknown;
    form?: FormData;
  }> = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const type = req.headers.get('content-type');
    got.push({
      url: req.url,
      auth: req.headers.get('authorization'),
      type,
      ...(type?.startsWith('multipart/') ? { form: await req.formData() } : { json: await req.json() }),
    });
    return reply();
  }) as typeof fetch;
  return { fetchFn, got };
}

describe('media requests', () => {
  it('checks what each kind needs', () => {
    expect(
      checkMediaRequest('image', { kind: 'json', json: { model: 'gpt-image-1', prompt: 'a cat' } }).model,
    ).toBe('gpt-image-1');
    const cases: Array<[Parameters<typeof checkMediaRequest>, RegExp]> = [
      [['image', { kind: 'json', json: { model: 'm' } }], /prompt/],
      [['speech', { kind: 'json', json: { model: 'm', input: 'hi' } }], /voice/],
      [['speech', { kind: 'json', json: { model: 'm', voice: 'alloy' } }], /input/],
      [['transcription', { kind: 'json', json: { model: 'm' } }], /multipart/],
    ];
    for (const [args, error] of cases) expect(() => checkMediaRequest(...args)).toThrow(error);
    const form = new FormData();
    form.append('model', 'whisper-1');
    expect(() => checkMediaRequest('transcription', { kind: 'form', form })).toThrow(/file/);
    form.append('file', new Blob([new Uint8Array(MAX_AUDIO_BYTES + 1)]), 'big.mp3');
    expect(() => checkMediaRequest('transcription', { kind: 'form', form })).toThrow(/25 MB/);
  });
});

describe('sendMedia', () => {
  it('asks for an image with the provider’s model id, and passes the JSON back', async () => {
    const p = provider(() => Response.json({ created: 1, data: [{ b64_json: 'aGk=' }] }));
    const req = checkMediaRequest('image', {
      kind: 'json',
      json: { model: 'codefree/images', prompt: 'a cat', size: '1024x1024' },
    });
    const res = await sendMedia(openai, req, 'gpt-image-1', { apiKey: 'sk', fetch: p.fetchFn });
    expect(p.got).toEqual([
      {
        url: 'https://api.openai.com/v1/images/generations',
        auth: 'Bearer sk',
        type: 'application/json',
        json: { model: 'gpt-image-1', prompt: 'a cat', size: '1024x1024' },
      },
    ]);
    expect(res.contentType).toMatch(/^application\/json/);
    expect(JSON.parse(new TextDecoder().decode(res.body))).toEqual({
      created: 1,
      data: [{ b64_json: 'aGk=' }],
    });
  });

  it('passes speech back as audio bytes', async () => {
    const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    const p = provider(() => new Response(audio, { headers: { 'content-type': 'audio/mpeg' } }));
    const req = checkMediaRequest('speech', {
      kind: 'json',
      json: { model: 'tts-1', voice: 'alloy', input: 'Hello' },
    });
    const res = await sendMedia(openai, req, 'tts-1', { apiKey: 'sk', fetch: p.fetchFn });
    expect(p.got[0]?.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(res.contentType).toBe('audio/mpeg');
    expect(new Uint8Array(res.body)).toEqual(audio);
  });

  it('sends the audio file on as a form, with the provider’s model id', async () => {
    const p = provider(() => Response.json({ text: 'Hello there.' }));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }), 'hello.mp3');
    form.append('model', 'codefree/transcribe');
    form.append('language', 'en');
    const req = checkMediaRequest('transcription', { kind: 'form', form });
    const groq: ProviderEndpoint = {
      protocol: 'openai-chat',
      baseUrl: 'https://api.groq.com/openai/v1',
      auth: { type: 'bearer' },
    };
    const res = await sendMedia(groq, req, 'whisper-large-v3', { apiKey: 'gsk', fetch: p.fetchFn });
    const sent = p.got[0];
    expect(sent?.url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(sent?.type).toMatch(/^multipart\/form-data; boundary=/);
    expect(sent?.form?.get('model')).toBe('whisper-large-v3');
    expect(sent?.form?.getAll('model')).toHaveLength(1);
    expect(sent?.form?.get('language')).toBe('en');
    const file = sent?.form?.get('file') as File;
    expect(file.name).toBe('hello.mp3');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(JSON.parse(new TextDecoder().decode(res.body))).toEqual({ text: 'Hello there.' });
  });

  it('fails clearly without a key or on a provider error', async () => {
    const req = checkMediaRequest('image', { kind: 'json', json: { model: 'm', prompt: 'x' } });
    await expect(sendMedia(openai, req, 'gpt-image-1')).rejects.toMatchObject({ kind: 'auth' });
    const limited = provider(() =>
      Response.json({ error: { message: 'Rate limit reached.' } }, { status: 429 }),
    );
    await expect(
      sendMedia(openai, req, 'gpt-image-1', { apiKey: 'sk', fetch: limited.fetchFn }),
    ).rejects.toMatchObject({
      kind: 'rate_limited',
    });
  });
});
