// SPDX-License-Identifier: Apache-2.0
// Embeddings (doc/04-gateway.md, endpoints: /v1/embeddings). The OpenAI wire shape in and out; providers on the
// OpenAI protocols serve POST {base}/embeddings. Anthropic's API has none. Runtime-neutral: fetch only.
//   encoding_format: OpenAI SDKs ask for base64 by default and decode it. The provider is asked for what the client
//   asked for; if it answers with the other form anyway, the gateway converts (float32, little-endian).
import { joinUrl, type ProviderEndpoint } from './adapter.js';
import { ProviderError, providerErrorFromResponse } from './errors.js';

export type EmbeddingInput = string | string[] | number[] | number[][];

export interface EmbeddingRequest {
  model: string;
  input: EmbeddingInput;
  /** Shorter vectors, for models that support it. */
  dimensions?: number;
  encodingFormat?: 'float' | 'base64';
  user?: string;
}

export interface EmbeddingResponse {
  model: string;
  /** In input order. Base64 strings when the request asked for them. */
  data: Array<{ index: number; embedding: number[] | string }>;
  usage: { inputTokens: number };
}

/** The most inputs in one request (OpenAI's limit). */
export const MAX_EMBEDDING_INPUTS = 2048;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isTokens = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length > 0 && v.every((n) => Number.isInteger(n) && n >= 0);

/** Validates an OpenAI-shape embeddings body. Throws an Error with a message for the client. */
export function parseEmbeddingRequest(body: unknown): EmbeddingRequest {
  if (!isObject(body)) throw new Error('The body must be a JSON object.');
  const { input, dimensions, encoding_format: format, user } = body;
  const model = typeof body.model === 'string' ? body.model : '';
  const valid =
    (typeof input === 'string' && input.length > 0) ||
    (Array.isArray(input) &&
      input.length > 0 &&
      input.length <= MAX_EMBEDDING_INPUTS &&
      (input.every((s) => typeof s === 'string' && s.length > 0) ||
        isTokens(input) ||
        input.every(isTokens)));
  if (!valid)
    throw new Error(
      `input: a non-empty string, or a list of up to ${MAX_EMBEDDING_INPUTS} strings or token arrays.`,
    );
  if (dimensions !== undefined && !(Number.isInteger(dimensions) && (dimensions as number) > 0))
    throw new Error('dimensions: a positive whole number.');
  if (format !== undefined && format !== 'float' && format !== 'base64')
    throw new Error('encoding_format: float or base64.');
  return {
    model,
    input: input as EmbeddingInput,
    ...(dimensions !== undefined ? { dimensions: dimensions as number } : {}),
    ...(format !== undefined ? { encodingFormat: format } : {}),
    ...(typeof user === 'string' ? { user } : {}),
  };
}

/** How many inputs a request has. */
export const inputCount = (input: EmbeddingInput): number =>
  typeof input === 'string' || isTokens(input) ? 1 : input.length;

/** Rough input tokens, for the context check: characters / 4, or the token count. */
export function estimateEmbeddingTokens(input: EmbeddingInput): number {
  if (typeof input === 'string') return Math.ceil(input.length / 4);
  if (isTokens(input)) return input.length;
  return (input as Array<string | number[]>).reduce(
    (n, item) => n + (typeof item === 'string' ? Math.ceil(item.length / 4) : item.length),
    0,
  );
}

export function floatsToBase64(values: readonly number[]): string {
  const bytes = new Uint8Array(new Float32Array(values).buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function base64ToFloats(text: string): number[] {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length % 4 !== 0) throw new Error('A base64 embedding is not a list of float32 values.');
  return Array.from(new Float32Array(bytes.buffer));
}

const EMBEDDING_PROTOCOLS = new Set(['openai-chat', 'openai-responses']);

/** Whether a protocol has an embeddings endpoint. */
export const servesEmbeddings = (endpoint: ProviderEndpoint) => EMBEDDING_PROTOCOLS.has(endpoint.protocol);

/** One embeddings call. */
export async function embed(
  endpoint: ProviderEndpoint,
  req: EmbeddingRequest,
  options: { apiKey?: string; fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<EmbeddingResponse> {
  if (!servesEmbeddings(endpoint))
    throw new ProviderError('invalid_request', 'This provider has no embeddings API.', { status: 400 });
  const url = new URL(joinUrl(endpoint.baseUrl, '/embeddings'));
  const headers = new Headers({
    accept: 'application/json',
    'content-type': 'application/json',
    ...endpoint.headers,
  });
  if (endpoint.auth.type !== 'none') {
    if (!options.apiKey) throw new ProviderError('auth', 'No API key for this provider', { status: 401 });
    if (endpoint.auth.type === 'bearer') headers.set('authorization', `Bearer ${options.apiKey}`);
    else if (endpoint.auth.type === 'header') headers.set(endpoint.auth.name, options.apiKey);
    else url.searchParams.set(endpoint.auth.name, options.apiKey);
  }
  const wanted = req.encodingFormat ?? 'float';
  const body = {
    model: req.model,
    input: req.input,
    ...(req.dimensions !== undefined ? { dimensions: req.dimensions } : {}),
    ...(req.encodingFormat ? { encoding_format: req.encodingFormat } : {}),
    ...(req.user ? { user: req.user } : {}),
  };
  let res: Response;
  try {
    res = await (options.fetch ?? fetch)(
      new Request(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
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
  const json = (await res.json()) as { model?: unknown; data?: unknown; usage?: { prompt_tokens?: unknown } };
  if (!Array.isArray(json.data))
    throw new ProviderError('server', 'The provider sent embeddings in an unexpected shape.', {
      status: 502,
    });
  const data = json.data.map((item, i) => {
    const raw = isObject(item) ? item.embedding : undefined;
    const index = isObject(item) && Number.isInteger(item.index) ? (item.index as number) : i;
    let embedding: number[] | string;
    if (typeof raw === 'string') embedding = wanted === 'base64' ? raw : base64ToFloats(raw);
    else if (Array.isArray(raw) && raw.every((n) => typeof n === 'number'))
      embedding = wanted === 'base64' ? floatsToBase64(raw) : raw;
    else
      throw new ProviderError('server', 'The provider sent an embedding that is not a vector.', {
        status: 502,
      });
    return { index, embedding };
  });
  data.sort((a, b) => a.index - b.index);
  return {
    model: typeof json.model === 'string' ? json.model : req.model,
    data,
    usage: { inputTokens: Number(json.usage?.prompt_tokens) || 0 },
  };
}

/** The OpenAI response body. */
export function buildEmbeddingResponse(res: EmbeddingResponse, model: string) {
  return {
    object: 'list',
    data: res.data.map((d) => ({ object: 'embedding', index: d.index, embedding: d.embedding })),
    model,
    usage: { prompt_tokens: res.usage.inputTokens, total_tokens: res.usage.inputTokens },
  };
}
