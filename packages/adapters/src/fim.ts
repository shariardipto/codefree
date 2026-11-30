// SPDX-License-Identifier: Apache-2.0
// Fill-in-the-middle completions (doc/04-gateway.md, endpoints: /v1/completions). OpenAI's completions shape in and
// out (`prompt`, `suffix`); providers do FIM in one of three ways (the manifest's `fim.style`):
//   suffix    POST {base}/completions with `suffix` (OpenAI-compatible servers such as Ollama)
//   mistral   POST {base}/fim/completions, answered like a chat completion (Codestral)
//   deepseek  POST {origin}/beta/completions with `suffix`
// Runtime-neutral: fetch only.
import { joinUrl, type ProviderEndpoint } from './adapter.js';
import { ProviderError, providerErrorFromResponse } from './errors.js';

export type FimStyle = 'suffix' | 'mistral' | 'deepseek';
export const FIM_STYLES: readonly FimStyle[] = ['suffix', 'mistral', 'deepseek'];

export interface FimRequest {
  model: string;
  prompt: string;
  suffix?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  stream?: boolean;
}

export interface FimResponse {
  model: string;
  text: string;
  finishReason: 'stop' | 'length';
  usage: { inputTokens: number; outputTokens: number };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** Validates an OpenAI completions body. Throws an Error with a message for the client. */
export function parseFimRequest(body: unknown): FimRequest {
  if (!isObject(body)) throw new Error('The body must be a JSON object.');
  const { prompt, suffix, max_tokens: maxTokens, temperature, top_p: topP, stop, stream } = body;
  if (typeof prompt !== 'string')
    throw new Error('prompt: a string (lists of prompts and token arrays are not supported).');
  if (suffix !== undefined && suffix !== null && typeof suffix !== 'string')
    throw new Error('suffix: a string.');
  if (maxTokens !== undefined && !(Number.isInteger(maxTokens) && (maxTokens as number) > 0))
    throw new Error('max_tokens: a positive whole number.');
  if (temperature !== undefined && !finite(temperature, 0, 2)) throw new Error('temperature: from 0 to 2.');
  if (topP !== undefined && !finite(topP, 0, 1)) throw new Error('top_p: from 0 to 1.');
  const stops = typeof stop === 'string' ? [stop] : stop;
  if (
    stops !== undefined &&
    stops !== null &&
    !(Array.isArray(stops) && stops.every((s) => typeof s === 'string'))
  )
    throw new Error('stop: a string or a list of strings.');
  return {
    model: typeof body.model === 'string' ? body.model : '',
    prompt,
    ...(typeof suffix === 'string' ? { suffix } : {}),
    ...(maxTokens !== undefined ? { maxTokens: maxTokens as number } : {}),
    ...(temperature !== undefined ? { temperature: temperature as number } : {}),
    ...(topP !== undefined ? { topP: topP as number } : {}),
    ...(Array.isArray(stops) && stops.length ? { stop: stops as string[] } : {}),
    ...(stream === true ? { stream: true } : {}),
  };
}

/** Rough input tokens for the context check: characters / 4. */
export const estimateFimTokens = (req: FimRequest) =>
  Math.ceil((req.prompt.length + (req.suffix?.length ?? 0)) / 4);

function urlFor(endpoint: ProviderEndpoint, style: FimStyle): URL {
  if (style === 'deepseek') return new URL('/beta/completions', new URL(endpoint.baseUrl).origin);
  return new URL(joinUrl(endpoint.baseUrl, style === 'mistral' ? '/fim/completions' : '/completions'));
}

/** One FIM call, in the provider's style. */
export async function fillInMiddle(
  endpoint: ProviderEndpoint,
  style: FimStyle,
  req: FimRequest,
  options: { apiKey?: string; fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<FimResponse> {
  const url = urlFor(endpoint, style);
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
  const body = {
    model: req.model,
    prompt: req.prompt,
    ...(req.suffix !== undefined ? { suffix: req.suffix } : {}),
    ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...(req.topP !== undefined ? { top_p: req.topP } : {}),
    ...(req.stop ? { stop: req.stop } : {}),
    stream: false,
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
  const json = (await res.json()) as {
    model?: unknown;
    choices?: Array<{ text?: unknown; message?: { content?: unknown }; finish_reason?: unknown }>;
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  };
  const choice = Array.isArray(json.choices) ? json.choices[0] : undefined;
  const text = style === 'mistral' ? choice?.message?.content : choice?.text;
  if (typeof text !== 'string')
    throw new ProviderError('server', 'The provider sent a completion in an unexpected shape.', {
      status: 502,
    });
  return {
    model: typeof json.model === 'string' ? json.model : req.model,
    text,
    finishReason: choice?.finish_reason === 'length' ? 'length' : 'stop',
    usage: {
      inputTokens: Number(json.usage?.prompt_tokens) || 0,
      outputTokens: Number(json.usage?.completion_tokens) || 0,
    },
  };
}

/** The OpenAI completion body. */
export function buildFimResponse(res: FimResponse, model: string, id: string, created: number) {
  return {
    id,
    object: 'text_completion',
    created,
    model,
    choices: [{ index: 0, text: res.text, logprobs: null, finish_reason: res.finishReason }],
    usage: {
      prompt_tokens: res.usage.inputTokens,
      completion_tokens: res.usage.outputTokens,
      total_tokens: res.usage.inputTokens + res.usage.outputTokens,
    },
  };
}

/** The same answer as one server-sent event, then [DONE], for clients that ask to stream. */
export function buildFimStream(res: FimResponse, model: string, id: string, created: number): string {
  const chunk = {
    id,
    object: 'text_completion',
    created,
    model,
    choices: [{ index: 0, text: res.text, logprobs: null, finish_reason: res.finishReason }],
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}
