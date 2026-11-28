// SPDX-License-Identifier: Apache-2.0
// Generic HTTP adapter per wire protocol (doc/04-gateway.md, adapter tiers). Runtime-neutral: fetch + streams.
import {
  type CanonicalRequest,
  type CanonicalResponse,
  FORMATS,
  type FormatId,
  SseParser,
  type StreamEvent,
} from '@codefree/canonical';
import { ProviderError, providerErrorFromResponse } from './errors.js';
import { applyQuirks, type Quirk } from './quirks.js';

export type Protocol = FormatId;

/** How the key is presented (manifest `auth.type`). OAuth flows resolve to a bearer token before this. */
export type AuthSpec =
  | { type: 'bearer' }
  | { type: 'header'; name: string }
  | { type: 'query'; name: string }
  | { type: 'none' };

export interface ProviderEndpoint {
  protocol: Protocol;
  /** e.g. https://api.groq.com/openai/v1 or https://api.anthropic.com/v1 */
  baseUrl: string;
  auth: AuthSpec;
  headers?: Readonly<Record<string, string>>;
  quirks?: readonly Quirk[];
}

export interface CallOptions {
  /** Decrypted in memory for this call only (doc/06-crypto.md, plaintext rules). */
  apiKey?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

export interface ModelInfo {
  id: string;
  ownedBy?: string;
  created?: number;
}

const PATHS: Record<Protocol, string> = {
  'openai-chat': '/chat/completions',
  'openai-responses': '/responses',
  'anthropic-messages': '/messages',
};

const PROTOCOL_HEADERS: Partial<Record<Protocol, Record<string, string>>> = {
  'anthropic-messages': { 'anthropic-version': '2023-06-01' },
};

/** Cap on how much of an error body is read (enough for any JSON error, bounded for hostile servers). */

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`;
}

function authorise(auth: AuthSpec, apiKey: string | undefined, headers: Headers, url: URL): void {
  if (auth.type === 'none') return;
  if (!apiKey) throw new ProviderError('auth', 'No API key for this provider', { status: 401 });
  if (auth.type === 'bearer') headers.set('authorization', `Bearer ${apiKey}`);
  else if (auth.type === 'header') headers.set(auth.name, apiKey);
  else url.searchParams.set(auth.name, apiKey);
}

function baseHeaders(endpoint: ProviderEndpoint, accept: string): Headers {
  return new Headers({ accept, ...PROTOCOL_HEADERS[endpoint.protocol], ...endpoint.headers });
}

/** Build the provider HTTP request for a canonical request. Pure: no I/O. */
export function buildHttpRequest(
  endpoint: ProviderEndpoint,
  req: CanonicalRequest,
  options: CallOptions = {},
): Request {
  const body = applyQuirks(FORMATS[endpoint.protocol].buildRequest(req), endpoint.quirks ?? []);
  const url = new URL(joinUrl(endpoint.baseUrl, PATHS[endpoint.protocol]));
  const headers = baseHeaders(endpoint, req.stream ? 'text/event-stream' : 'application/json');
  headers.set('content-type', 'application/json');
  authorise(endpoint.auth, options.apiKey, headers, url);
  return new Request(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

async function send(request: Request, options: CallOptions): Promise<Response> {
  const doFetch = options.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(request);
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    throw new ProviderError(
      aborted ? 'timeout' : 'network',
      aborted ? 'Request aborted' : 'Network error reaching the provider',
      { cause: err },
    );
  }
  if (res.ok) return res;
  throw await providerErrorFromResponse(res);
}

/** Non-streaming call. */
export async function complete(
  endpoint: ProviderEndpoint,
  req: CanonicalRequest,
  options: CallOptions = {},
): Promise<CanonicalResponse> {
  const res = await send(buildHttpRequest(endpoint, { ...req, stream: false }, options), options);
  return FORMATS[endpoint.protocol].parseResponse(await res.json());
}

/** Streaming call. Always ends with exactly one `finish` or `error` event. */
export async function* stream(
  endpoint: ProviderEndpoint,
  req: CanonicalRequest,
  options: CallOptions = {},
): AsyncGenerator<StreamEvent> {
  const res = await send(buildHttpRequest(endpoint, { ...req, stream: true }, options), options);
  if (!res.body)
    throw new ProviderError('server', 'Provider returned an empty stream', { status: res.status });
  const parse = FORMATS[endpoint.protocol].createStreamParser();
  const sse = new SseParser();
  let ended = false;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const events = done ? sse.flush() : sse.push(value);
      for (const e of events) {
        for (const ev of parse(e)) {
          if (ended) continue;
          if (ev.type === 'finish' || ev.type === 'error') ended = true;
          yield ev;
        }
      }
      if (done) break;
    }
    // OpenAI-compatible servers sometimes close without `[DONE]`; the parser can still finish cleanly.
    if (!ended && endpoint.protocol === 'openai-chat') {
      for (const ev of parse({ data: '[DONE]' })) {
        ended = true;
        yield ev;
      }
    }
    if (!ended)
      yield { type: 'error', error: { type: 'stream_truncated', message: 'Provider stream ended early' } };
  } finally {
    reader.releaseLock();
  }
}

/** Discovery: GET {base}/models (OpenAI and Anthropic share the `data[].id` shape). */
export async function listModels(
  endpoint: ProviderEndpoint,
  options: CallOptions = {},
): Promise<ModelInfo[]> {
  const url = new URL(joinUrl(endpoint.baseUrl, '/models'));
  if (endpoint.protocol === 'anthropic-messages') url.searchParams.set('limit', '1000');
  const headers = baseHeaders(endpoint, 'application/json');
  authorise(endpoint.auth, options.apiKey, headers, url);
  const res = await send(
    new Request(url, { method: 'GET', headers, ...(options.signal ? { signal: options.signal } : {}) }),
    options,
  );
  const body = (await res.json()) as { data?: unknown };
  if (!Array.isArray(body.data)) return [];
  return body.data.flatMap((m): ModelInfo[] => {
    if (typeof m !== 'object' || m === null || typeof (m as { id?: unknown }).id !== 'string') return [];
    const r = m as { id: string; owned_by?: unknown; created?: unknown };
    const info: ModelInfo = { id: r.id };
    if (typeof r.owned_by === 'string') info.ownedBy = r.owned_by;
    if (typeof r.created === 'number') info.created = r.created;
    return [info];
  });
}
