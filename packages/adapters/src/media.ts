// SPDX-License-Identifier: Apache-2.0
// Media endpoints (doc/04-gateway.md, endpoints): images, speech and transcriptions in OpenAI's shapes, for the
// OpenAI-compatible providers that serve them. The gateway passes the request on with the provider's own model id and
// passes the answer back as it came (JSON, audio or text). Runtime-neutral: fetch, FormData and Blob only.
import { joinUrl, type ProviderEndpoint } from './adapter.js';
import { ProviderError, providerErrorFromResponse } from './errors.js';

export type MediaKind = 'image' | 'speech' | 'transcription';
export const MEDIA_KINDS: readonly MediaKind[] = ['image', 'speech', 'transcription'];

/** OpenAI's paths, under the provider's base URL. */
export const MEDIA_PATHS: Readonly<Record<MediaKind, string>> = {
  image: '/images/generations',
  speech: '/audio/speech',
  transcription: '/audio/transcriptions',
};

/** OpenAI's upload limit for audio. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/** A media request as the client sent it: JSON (images, speech) or a form with the audio file (transcriptions). */
export type MediaBody = { kind: 'json'; json: Record<string, unknown> } | { kind: 'form'; form: FormData };

export interface MediaRequest {
  kind: MediaKind;
  model: string;
  body: MediaBody;
}

export interface MediaResponse {
  status: number;
  contentType: string;
  body: ArrayBuffer;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks what the provider needs to see. Throws an Error with a message for the client. */
export function checkMediaRequest(kind: MediaKind, body: MediaBody): MediaRequest {
  if (kind === 'transcription') {
    if (body.kind !== 'form') throw new Error('Send the audio as multipart/form-data, with a `file` field.');
    const file = body.form.get('file');
    if (!(file instanceof Blob)) throw new Error('file: the audio to transcribe.');
    if (file.size > MAX_AUDIO_BYTES) throw new Error('file: larger than 25 MB.');
    const model = body.form.get('model');
    return { kind, model: typeof model === 'string' ? model : '', body };
  }
  if (body.kind !== 'json' || !isObject(body.json)) throw new Error('The body must be a JSON object.');
  const json = body.json;
  if (kind === 'image' && (typeof json.prompt !== 'string' || !json.prompt.trim()))
    throw new Error('prompt: what to draw.');
  if (kind === 'speech') {
    if (typeof json.input !== 'string' || !json.input.trim()) throw new Error('input: the text to speak.');
    if (typeof json.voice !== 'string' && !isObject(json.voice))
      throw new Error('voice: which voice to use.');
  }
  return { kind, model: typeof json.model === 'string' ? json.model : '', body };
}

/** One call: the client's request, with the provider's model id. */
export async function sendMedia(
  endpoint: ProviderEndpoint,
  req: MediaRequest,
  model: string,
  options: { apiKey?: string; fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<MediaResponse> {
  const url = new URL(joinUrl(endpoint.baseUrl, MEDIA_PATHS[req.kind]));
  const headers = new Headers({ ...endpoint.headers });
  if (endpoint.auth.type !== 'none') {
    if (!options.apiKey) throw new ProviderError('auth', 'No API key for this provider', { status: 401 });
    if (endpoint.auth.type === 'bearer') headers.set('authorization', `Bearer ${options.apiKey}`);
    else if (endpoint.auth.type === 'header') headers.set(endpoint.auth.name, options.apiKey);
    else url.searchParams.set(endpoint.auth.name, options.apiKey);
  }
  let body: BodyInit;
  if (req.body.kind === 'json') {
    headers.set('content-type', 'application/json');
    body = JSON.stringify({ ...req.body.json, model });
  } else {
    const form = new FormData();
    for (const [name, value] of req.body.form.entries()) if (name !== 'model') form.append(name, value);
    form.append('model', model);
    body = form; // fetch sets the multipart boundary
  }
  let res: Response;
  try {
    res = await (options.fetch ?? fetch)(
      new Request(url, {
        method: 'POST',
        headers,
        body,
        ...(options.signal ? { signal: options.signal } : {}),
      }),
    );
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    throw new ProviderError(
      aborted ? 'timeout' : 'network',
      aborted ? 'Request aborted' : 'Network error reaching the provider',
      { cause: err },
    );
  }
  if (!res.ok) throw await providerErrorFromResponse(res);
  return {
    status: res.status,
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    body: await res.arrayBuffer(),
  };
}
