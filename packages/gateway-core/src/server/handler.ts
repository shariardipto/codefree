// SPDX-License-Identifier: Apache-2.0
// The local gateway (doc/04-gateway.md): one fetch handler that the CLI binds to 127.0.0.1. REVIEW REQUIRED.
// Every request: Host allowlist → Origin/CORS → token → parse in the client's format → route with failover →
// answer in the client's format. Keys are decrypted per call, in memory only (doc/06). Nothing reaches Codefree's
// servers (R1).
import {
  buildEmbeddingResponse,
  buildFimResponse,
  buildFimStream,
  checkMediaRequest,
  complete,
  type EmbeddingResponse,
  embed,
  estimateEmbeddingTokens,
  estimateFimTokens,
  type FimResponse,
  type FimStyle,
  fillInMiddle,
  type MediaBody,
  type MediaKind,
  type MediaResponse,
  type ProviderEndpoint,
  parseEmbeddingRequest,
  parseFimRequest,
  sendMedia,
  stream,
} from '@codefree/adapters';
import {
  type CanonicalRequest,
  type CanonicalResponse,
  FORMATS,
  type FormatId,
  formatSse,
  SSE_KEEPALIVE,
  type StreamEvent,
  TranslationError,
} from '@codefree/canonical';
import { cleanErrorMessage } from '@codefree/shared';
import { type HealthStore, routeKey } from '../health.js';
import { handleMcp, type McpHub } from '../mcp.js';
import {
  type AttemptLog,
  type Classified,
  classifyError,
  NoRouteError,
  type Route,
  RouteFailedError,
  type RoutePolicy,
  type RouteRequest,
  routeRequest,
} from '../router.js';
import type { Random } from '../strategy.js';
import { recoverToolCalls } from '../tool-text.js';
import { errorResponse, GatewayError } from './errors.js';
import { checkOrigin, hostAllowed, loopbackHosts, pairingCors } from './guards.js';
import { type Pairing, pairableOrigin } from './pairing.js';
import { checkToolToken, MCP_SCOPE, sameSecret, type TokenStore, type ToolToken } from './tokens.js';
import { assertUrlAllowed, type ResolveHost, UrlBlockedError } from './url-guard.js';

export interface Upstream {
  route: Route;
  endpoint: ProviderEndpoint;
  /** Decrypts the key in memory for this call only (doc/06-crypto.md). */
  apiKey(): Promise<string | undefined>;
  /** Custom and local endpoints go through the URL guard before every call. */
  custom?: { allowPrivate: boolean };
  /** How this provider fills in the middle, when it does. */
  fimStyle?: FimStyle;
}

export interface Resolution {
  upstreams: Upstream[];
  policy: RoutePolicy;
}

export interface RouteResolver {
  /** The upstreams for a requested model name: a profile, an alias or a model. Throws GatewayError('not_found'). */
  resolve(model: string, token: ToolToken): Promise<Resolution>;
  /** Ids listed by /v1/models: profiles first (codefree/<name>), then aliases and models. */
  models(token: ToolToken): Promise<string[]>;
}

/** One row per attempt (doc/04, usage). Never prompt text. */
export interface UsageEntry {
  at: number;
  tool: string;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  errorKind?: string;
}

export interface UsageSink {
  record(entry: UsageEntry): void | Promise<void>;
}

/** `codefree gateway` control, behind the local admin token. */
export interface LocalControl {
  status(): Promise<Record<string, unknown>>;
  reload(): Promise<void>;
  listTokens(): Promise<unknown[]>;
  revokeToken(id: string): Promise<boolean>;
}

export interface GatewayOptions {
  port: number;
  tokens: TokenStore;
  resolver: RouteResolver;
  health: HealthStore;
  /** For /local/*. Kept in a 0600 file by the CLI. */
  adminToken: string;
  local?: LocalControl;
  usage?: UsageSink;
  /** Browser origins allowed after pairing (P3). Empty by default: no browser may call the gateway. */
  allowedOrigins?: readonly string[];
  /** Pairing web pages (the Playground): their origins are allowed once the user approves in the terminal. */
  pairing?: Pairing;
  resolveHost?: ResolveHost;
  /** /mcp (ADR-027): the tools this device may serve. Without it, /mcp answers 404. */
  mcp?: { hub: McpHub; version: string };
  /** Provider calls; tests pass a fixture fetch. */
  fetch?: typeof fetch;
  now?: () => number;
  random?: Random;
  keepAliveMs?: number;
}

export const ROUTE_HEADER = 'x-codefree-route';
export const KEEP_ALIVE_MS = 15_000;
/** Assumed output size when a request doesn't set one, for context checks. */
const DEFAULT_OUTPUT_TOKENS = 4_096;
/** Rough cost of one image or file in tokens, for context checks. */
const MEDIA_TOKENS = 1_000;

const GENERATE: Readonly<Record<string, FormatId>> = {
  '/v1/chat/completions': 'openai-chat',
  '/v1/responses': 'openai-responses',
  '/v1/messages': 'anthropic-messages',
};

const MEDIA_ROUTES: Readonly<Record<string, MediaKind>> = {
  '/v1/images/generations': 'image',
  '/v1/audio/speech': 'speech',
  '/v1/audio/transcriptions': 'transcription',
};

const errorFormat = (path: string): FormatId =>
  path.startsWith('/v1/messages') ? 'anthropic-messages' : 'openai-chat';

/** Characters / 4, plus a flat cost per image or file: enough for "does it fit" decisions. */
export function estimateInputTokens(req: CanonicalRequest): number {
  let chars = req.system.reduce((n, p) => n + p.text.length, 0);
  let media = 0;
  for (const message of req.messages) {
    for (const part of message.content) {
      if (part.type === 'text') chars += part.text.length;
      else if (part.type === 'tool_call') chars += part.arguments.length + part.name.length;
      else if (part.type === 'tool_result') chars += JSON.stringify(part).length;
      else if (part.type === 'reasoning') chars += (part as { text?: string }).text?.length ?? 0;
      else media += 1;
    }
  }
  for (const tool of req.tools ?? []) chars += JSON.stringify(tool).length;
  return Math.ceil(chars / 4) + media * MEDIA_TOKENS;
}

const needsVision = (req: CanonicalRequest) =>
  req.messages.some((m) => m.content.some((p) => p.type === 'image' || p.type === 'file'));

function routeHeader(attempts: readonly AttemptLog[]): string {
  const name = (a: AttemptLog) => `${a.route.provider}/${a.route.model}`;
  const last = attempts.at(-1);
  const earlier = attempts.slice(0, -1).map(name);
  return `${last ? name(last) : ''}${earlier.length ? `; fallbacks=${earlier.join(',')}` : ''}`;
}

function toGatewayError(error: unknown): GatewayError {
  if (error instanceof GatewayError) return error;
  if (error instanceof NoRouteError || error instanceof TranslationError) {
    return new GatewayError('invalid_request', error.message);
  }
  if (error instanceof RouteFailedError) {
    const last = error.attempts.at(-1);
    const detail = last?.message ? ` Last error: ${last.message}` : '';
    switch (error.kind) {
      case 'rate_limited':
      case 'quota_exhausted':
        return new GatewayError('rate_limited', `Every route is rate-limited right now.${detail}`);
      case 'overloaded':
        return new GatewayError('overloaded', `Every route is overloaded right now.${detail}`);
      case 'invalid_request':
      case 'content_filtered':
      case 'context_overflow':
        return new GatewayError('invalid_request', last?.message ?? error.message);
      default:
        return new GatewayError('upstream', `${error.message}${detail}`);
    }
  }
  return new GatewayError('upstream', 'The gateway hit an internal error.');
}

/** A route whose endpoint the URL guard blocks is unusable, not unhealthy: park it, don't count it. */
const classify = (error: unknown): Classified =>
  error instanceof UrlBlockedError ? { kind: 'model_unavailable' } : classifyError(error);

type Outcome =
  | { kind: 'complete'; response: CanonicalResponse }
  | { kind: 'stream'; first: IteratorResult<StreamEvent>; events: AsyncGenerator<StreamEvent> };

/** Recovers tool calls a model wrote as text (doc/04, tool-calling quality), for declared tools only. */
function withRecoveredToolCalls(req: CanonicalRequest, res: CanonicalResponse): CanonicalResponse {
  if (!req.tools?.length || res.content.some((p) => p.type === 'tool_call')) return res;
  const text = res.content
    .filter((p) => p.type === 'text')
    .map((p) => (p as { text: string }).text)
    .join('');
  const recovered = recoverToolCalls(text, { tools: req.tools.map((t) => t.name) });
  if (!recovered) return res;
  const others = res.content.filter((p) => p.type !== 'text');
  return {
    ...res,
    content: [
      ...others,
      ...(recovered.text ? [{ type: 'text' as const, text: recovered.text }] : []),
      ...recovered.calls.map((c) => ({ type: 'tool_call' as const, ...c })),
    ],
    stopReason: 'tool_use',
  };
}

export function createGateway(options: GatewayOptions): (request: Request) => Promise<Response> {
  const allowedHosts = loopbackHosts(options.port);
  const allowedOrigins = options.allowedOrigins ?? [];
  const now = options.now ?? Date.now;
  const keepAliveMs = options.keepAliveMs ?? KEEP_ALIVE_MS;

  const recordUsage = (entry: UsageEntry) => {
    try {
      void Promise.resolve(options.usage?.record(entry)).catch(() => {});
    } catch {
      // Usage logging never breaks a request.
    }
  };

  async function handleLocal(request: Request, path: string): Promise<Response> {
    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    if (!sameSecret(bearer, options.adminToken))
      throw new GatewayError('authentication', 'Send the local admin token.');
    // `codefree gateway pair`: the requests waiting, and the user's answer.
    if (path.startsWith('/local/pairs')) {
      const pairing = options.pairing;
      if (!pairing) throw new GatewayError('not_found', 'Pairing is not enabled.');
      if (request.method === 'GET' && path === '/local/pairs')
        return Response.json({ pending: await pairing.pending(now()) });
      const body = (await request.json().catch(() => ({}))) as { id?: unknown };
      if (typeof body.id !== 'string') throw new GatewayError('invalid_request', 'id: required');
      if (request.method === 'POST' && path === '/local/pairs/approve')
        return Response.json({ approved: await pairing.approve(body.id, now()) });
      if (request.method === 'POST' && path === '/local/pairs/deny')
        return Response.json({ denied: await pairing.deny(body.id) });
    }
    const local = options.local;
    if (!local) throw new GatewayError('not_found', 'Local control is not enabled.');
    const json = (body: unknown) => Response.json(body);
    if (request.method === 'GET' && path === '/local/status')
      return json({ status: 'ok', ...(await local.status()) });
    if (request.method === 'POST' && path === '/local/reload') {
      await local.reload();
      return json({ reloaded: true });
    }
    if (request.method === 'GET' && path === '/local/tokens')
      return json({ tokens: await local.listTokens() });
    if (request.method === 'POST' && path === '/local/tokens/revoke') {
      const body = (await request.json().catch(() => ({}))) as { id?: unknown };
      if (typeof body.id !== 'string') throw new GatewayError('invalid_request', 'id: required');
      return json({ revoked: await local.revokeToken(body.id) });
    }
    throw new GatewayError('not_found', `No such endpoint: ${request.method} ${path}`);
  }

  /** One attempt's upstream and call options: custom endpoints pass the URL guard first; the key is decrypted now. */
  async function prepare(byKey: ReadonlyMap<string, Upstream>, route: Route, signal: AbortSignal) {
    const upstream = byKey.get(routeKey(route));
    if (!upstream) throw new GatewayError('upstream', 'Route table changed during the request.');
    if (upstream.custom) {
      await assertUrlAllowed(upstream.endpoint.baseUrl, {
        allowPrivate: upstream.custom.allowPrivate,
        ...(options.resolveHost ? { resolve: options.resolveHost } : {}),
      });
    }
    const apiKey = await upstream.apiKey();
    const call = {
      ...(apiKey ? { apiKey } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      signal,
    };
    return { upstream, call };
  }

  function recordFailures(token: ToolToken, attempts: readonly AttemptLog[]) {
    for (const failed of attempts.slice(0, -1)) {
      recordUsage({
        at: now(),
        tool: token.tool,
        provider: failed.route.provider,
        model: failed.route.model,
        latencyMs: failed.ms,
        ...(failed.kind ? { errorKind: failed.kind } : {}),
      });
    }
  }

  /** POST /v1/embeddings: OpenAI's shape, routed to embedding models only. */
  async function embeddings(request: Request, token: ToolToken): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new GatewayError('invalid_request', 'The body must be JSON.');
    }
    let req: ReturnType<typeof parseEmbeddingRequest>;
    try {
      req = parseEmbeddingRequest(body);
    } catch (error) {
      throw new GatewayError('invalid_request', error instanceof Error ? error.message : 'Invalid request.');
    }
    const requested = req.model || token.profile;
    if (!requested) throw new GatewayError('invalid_request', 'model: required.');
    const { upstreams, policy } = await options.resolver.resolve(requested, token);
    const byKey = new Map(upstreams.map((u) => [routeKey(u.route), u]));
    const abort = new AbortController();
    request.signal?.addEventListener('abort', () => abort.abort(), { once: true });
    const outcome = await routeRequest<EmbeddingResponse>(
      upstreams.map((u) => u.route),
      { inputTokens: estimateEmbeddingTokens(req.input), maxOutputTokens: 0, embedding: true },
      policy,
      {
        health: options.health,
        now,
        classify,
        signal: abort.signal,
        ...(options.random ? { random: options.random } : {}),
        attempt: async (route) => {
          const { upstream, call } = await prepare(byKey, route, abort.signal);
          const value = await embed(upstream.endpoint, { ...req, model: route.model }, call);
          return { value, outputTokens: 0 };
        },
      },
    );
    recordFailures(token, outcome.attempts);
    recordUsage({
      at: now(),
      tool: token.tool,
      provider: outcome.route.provider,
      model: outcome.route.model,
      latencyMs: outcome.attempts.at(-1)?.ms ?? 0,
      inputTokens: outcome.value.usage.inputTokens,
      outputTokens: 0,
    });
    return Response.json(buildEmbeddingResponse(outcome.value, outcome.route.model), {
      headers: { [ROUTE_HEADER]: routeHeader(outcome.attempts) },
    });
  }

  /** POST /v1/completions: OpenAI's completions shape, routed to models that fill in the middle. */
  async function completions(request: Request, token: ToolToken): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new GatewayError('invalid_request', 'The body must be JSON.');
    }
    let req: ReturnType<typeof parseFimRequest>;
    try {
      req = parseFimRequest(body);
    } catch (error) {
      throw new GatewayError('invalid_request', error instanceof Error ? error.message : 'Invalid request.');
    }
    const requested = req.model || token.profile;
    if (!requested) throw new GatewayError('invalid_request', 'model: required.');
    const { upstreams, policy } = await options.resolver.resolve(requested, token);
    const byKey = new Map(upstreams.map((u) => [routeKey(u.route), u]));
    const abort = new AbortController();
    request.signal?.addEventListener('abort', () => abort.abort(), { once: true });
    const outcome = await routeRequest<FimResponse>(
      upstreams.map((u) => u.route),
      { inputTokens: estimateFimTokens(req), maxOutputTokens: req.maxTokens ?? 256, fim: true },
      policy,
      {
        health: options.health,
        now,
        classify,
        signal: abort.signal,
        ...(options.random ? { random: options.random } : {}),
        attempt: async (route) => {
          const { upstream, call } = await prepare(byKey, route, abort.signal);
          if (!upstream.fimStyle)
            throw new GatewayError('invalid_request', `${route.model} can't fill in the middle.`);
          const value = await fillInMiddle(
            upstream.endpoint,
            upstream.fimStyle,
            { ...req, model: route.model },
            call,
          );
          return { value, outputTokens: value.usage.outputTokens };
        },
      },
    );
    recordFailures(token, outcome.attempts);
    recordUsage({
      at: now(),
      tool: token.tool,
      provider: outcome.route.provider,
      model: outcome.route.model,
      latencyMs: outcome.attempts.at(-1)?.ms ?? 0,
      inputTokens: outcome.value.usage.inputTokens,
      outputTokens: outcome.value.usage.outputTokens,
    });
    const id = `cmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
    const created = Math.floor(now() / 1000);
    const headers = { [ROUTE_HEADER]: routeHeader(outcome.attempts) };
    // A client that asks to stream gets the whole answer as one event: FIM answers are short.
    if (req.stream)
      return new Response(buildFimStream(outcome.value, outcome.route.model, id, created), {
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          ...headers,
        },
      });
    return Response.json(buildFimResponse(outcome.value, outcome.route.model, id, created), { headers });
  }

  /** POST /v1/images/generations, /v1/audio/speech, /v1/audio/transcriptions: passed on to a media model as sent. */
  async function media(request: Request, kind: MediaKind, token: ToolToken): Promise<Response> {
    let body: MediaBody;
    try {
      body = (request.headers.get('content-type') ?? '').startsWith('multipart/form-data')
        ? { kind: 'form', form: await request.formData() }
        : { kind: 'json', json: (await request.json()) as Record<string, unknown> };
    } catch {
      throw new GatewayError(
        'invalid_request',
        'The body must be JSON, or a multipart form for transcriptions.',
      );
    }
    let req: ReturnType<typeof checkMediaRequest>;
    try {
      req = checkMediaRequest(kind, body);
    } catch (error) {
      throw new GatewayError('invalid_request', error instanceof Error ? error.message : 'Invalid request.');
    }
    const requested = req.model || token.profile;
    if (!requested) throw new GatewayError('invalid_request', 'model: required.');
    const { upstreams, policy } = await options.resolver.resolve(requested, token);
    const byKey = new Map(upstreams.map((u) => [routeKey(u.route), u]));
    const abort = new AbortController();
    request.signal?.addEventListener('abort', () => abort.abort(), { once: true });
    const outcome = await routeRequest<MediaResponse>(
      upstreams.map((u) => u.route),
      { inputTokens: 0, maxOutputTokens: 0, media: kind },
      policy,
      {
        health: options.health,
        now,
        classify,
        signal: abort.signal,
        ...(options.random ? { random: options.random } : {}),
        attempt: async (route) => {
          const { upstream, call } = await prepare(byKey, route, abort.signal);
          return { value: await sendMedia(upstream.endpoint, req, route.model, call) };
        },
      },
    );
    recordFailures(token, outcome.attempts);
    recordUsage({
      at: now(),
      tool: token.tool,
      provider: outcome.route.provider,
      model: outcome.route.model,
      latencyMs: outcome.attempts.at(-1)?.ms ?? 0,
    });
    return new Response(outcome.value.body, {
      status: outcome.value.status,
      headers: { 'content-type': outcome.value.contentType, [ROUTE_HEADER]: routeHeader(outcome.attempts) },
    });
  }

  async function parse(request: Request, format: FormatId): Promise<CanonicalRequest> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new GatewayError('invalid_request', 'The body must be JSON.');
    }
    try {
      return FORMATS[format].parseRequest(body);
    } catch (error) {
      throw new GatewayError('invalid_request', error instanceof Error ? error.message : 'Invalid request.');
    }
  }

  async function generate(request: Request, format: FormatId, token: ToolToken): Promise<Response> {
    const req = await parse(request, format);
    const requested = req.model || token.profile;
    if (!requested) throw new GatewayError('invalid_request', 'model: required.');
    const { upstreams, policy } = await options.resolver.resolve(requested, token);
    const byKey = new Map(upstreams.map((u) => [routeKey(u.route), u]));
    const needs: RouteRequest = {
      inputTokens: estimateInputTokens(req),
      maxOutputTokens: req.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
      tools: Boolean(req.tools?.length),
      vision: needsVision(req),
      jsonSchema: req.responseFormat?.type === 'json_schema',
    };
    const abort = new AbortController();
    request.signal?.addEventListener('abort', () => abort.abort(), { once: true });

    const outcome = await routeRequest<Outcome>(
      upstreams.map((u) => u.route),
      needs,
      policy,
      {
        health: options.health,
        now,
        classify,
        signal: abort.signal,
        ...(options.random ? { random: options.random } : {}),
        attempt: async (route) => {
          const { upstream, call } = await prepare(byKey, route, abort.signal);
          const started = now();
          const providerRequest = { ...req, model: route.model };
          if (req.stream) {
            const events = stream(upstream.endpoint, providerRequest, call);
            const first = await events.next(); // a provider that fails before its first byte still fails over
            return { value: { kind: 'stream', first, events }, ttftMs: now() - started };
          }
          const response = await complete(upstream.endpoint, providerRequest, call);
          return { value: { kind: 'complete', response }, outputTokens: response.usage.outputTokens };
        },
      },
    );

    recordFailures(token, outcome.attempts);
    const winner = outcome.attempts.at(-1);
    const headers = { [ROUTE_HEADER]: routeHeader(outcome.attempts) };
    const logSuccess = (usage?: { inputTokens: number; outputTokens: number }) =>
      recordUsage({
        at: now(),
        tool: token.tool,
        provider: outcome.route.provider,
        model: outcome.route.model,
        latencyMs: winner?.ms ?? 0,
        ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
      });

    if (outcome.value.kind === 'complete') {
      const response = withRecoveredToolCalls(req, outcome.value.response);
      logSuccess(response.usage);
      return Response.json(FORMATS[format].buildResponse(response), { headers });
    }
    return streamResponse(format, req, outcome.value, abort, headers, logSuccess);
  }

  function streamResponse(
    format: FormatId,
    req: CanonicalRequest,
    { first, events }: Extract<Outcome, { kind: 'stream' }>,
    abort: AbortController,
    headers: Record<string, string>,
    done: (usage?: { inputTokens: number; outputTokens: number }) => void,
  ): Response {
    const render = FORMATS[format].createStreamRenderer({ includeUsage: req.streamUsage ?? false });
    const encoder = new TextEncoder();
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    let finished = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearInterval(interval);
      done(usage);
    };
    // Push model: one loop forwards events as they arrive; an interval sends a keep-alive comment whenever the
    // stream was quiet for a whole interval, so proxies and clients don't time out a slow model.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let wroteSinceTick = true;
        const write = (text: string) => {
          if (finished) return;
          wroteSinceTick = true;
          controller.enqueue(encoder.encode(text));
        };
        const emit = (event: StreamEvent) => {
          if (event.type === 'finish') usage = event.usage;
          for (const sse of render(event)) write(formatSse(sse));
        };
        interval = setInterval(() => {
          if (!wroteSinceTick) write(SSE_KEEPALIVE);
          wroteSinceTick = false;
        }, keepAliveMs);
        void (async () => {
          try {
            if (!first.done) emit(first.value);
            for (;;) {
              const next = await events.next();
              if (next.done || finished) break;
              emit(next.value);
            }
            if (!finished) {
              finish();
              controller.close();
            }
          } catch (error) {
            if (!finished) {
              finish();
              controller.error(error);
            }
          }
        })();
      },
      async cancel() {
        abort.abort(); // the client went away: stop the provider call too
        finish();
        await events.return(undefined).catch(() => {});
      },
    });
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        ...headers,
      },
    });
  }

  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const format = errorFormat(path);
    if (!hostAllowed(request.headers, allowedHosts)) {
      return errorResponse(
        format,
        new GatewayError('permission', 'This gateway only answers on 127.0.0.1 and localhost.'),
      );
    }
    // Pairing: any page may ask, with its own origin; the token comes only after the user approves.
    if (path === '/pair/request' || path.startsWith('/pair/')) {
      const cors = pairingCors(request.headers);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      try {
        const pageOrigin = request.headers.get('origin');
        if (!options.pairing) throw new GatewayError('not_found', 'Pairing is not enabled.');
        if (!pairableOrigin(pageOrigin))
          throw new GatewayError('permission', 'Only a web page can ask to pair, from its own origin.');
        let reply: unknown;
        if (request.method === 'POST' && path === '/pair/request') {
          const r = await options.pairing.request(pageOrigin, now());
          reply = { id: r.id, code: r.code, expires_at: r.expiresAt };
        } else if (request.method === 'GET' && /^\/pair\/[0-9a-f-]{36}$/.test(path)) {
          reply = await options.pairing.poll(path.slice('/pair/'.length), pageOrigin, now());
        } else throw new GatewayError('not_found', `No such endpoint: ${request.method} ${path}`);
        return Response.json(reply, { headers: cors });
      } catch (error) {
        const gatewayError = toGatewayError(error);
        return errorResponse('openai-chat', gatewayError, cors);
      }
    }
    const paired =
      options.pairing && request.headers.has('origin') ? await options.pairing.origins().catch(() => []) : [];
    const origin = checkOrigin(request.headers, [...allowedOrigins, ...paired]);
    if (!origin.ok) {
      return errorResponse(
        format,
        new GatewayError('permission', 'Browser requests from this origin are not allowed.'),
      );
    }
    const cors = origin.corsHeaders;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      let response: Response;
      if (path.startsWith('/local/')) {
        response = await handleLocal(request, path);
      } else if (path === '/mcp') {
        if (!options.mcp) throw new GatewayError('not_found', 'MCP is not enabled on this gateway.');
        const auth = await checkToolToken(request.headers, options.tokens, now(), MCP_SCOPE);
        if (!auth.ok)
          throw new GatewayError(auth.status === 401 ? 'authentication' : 'permission', auth.message);
        void Promise.resolve(options.tokens.touch?.(auth.hash, now())).catch(() => {});
        if (request.method !== 'POST') {
          // No server-sent stream and no sessions: every reply comes with its POST.
          response = new Response(null, { status: 405, headers: { allow: 'POST' } });
        } else {
          let body: unknown;
          try {
            body = await request.json();
          } catch {
            body = undefined;
          }
          response =
            body === undefined
              ? Response.json(
                  { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'The body must be JSON.' } },
                  { status: 400 },
                )
              : await handleMcp(body, options.mcp.hub, { version: options.mcp.version }, request.signal);
        }
      } else {
        const auth = await checkToolToken(request.headers, options.tokens, now());
        if (!auth.ok)
          throw new GatewayError(auth.status === 401 ? 'authentication' : 'permission', auth.message);
        // A paired page's token works only from that page; a page can't use any other token.
        const pageOrigin = request.headers.get('origin');
        if ((auth.token.origin ?? null) !== pageOrigin)
          throw new GatewayError('permission', "This token isn't paired with this page.");
        void Promise.resolve(options.tokens.touch?.(auth.hash, now())).catch(() => {});
        const target = GENERATE[path];
        if (request.method === 'GET' && path === '/v1/models') {
          const ids = await options.resolver.models(auth.token);
          response = Response.json({
            object: 'list',
            data: ids.map((id) => ({ id, object: 'model', created: 0, owned_by: 'codefree' })),
          });
        } else if (request.method === 'POST' && path === '/v1/messages/count_tokens') {
          response = Response.json({
            input_tokens: estimateInputTokens(await parse(request, 'anthropic-messages')),
          });
        } else if (request.method === 'POST' && MEDIA_ROUTES[path]) {
          response = await media(request, MEDIA_ROUTES[path] as MediaKind, auth.token);
        } else if (request.method === 'POST' && path === '/v1/completions') {
          response = await completions(request, auth.token);
        } else if (request.method === 'POST' && path === '/v1/embeddings') {
          response = await embeddings(request, auth.token);
        } else if (request.method === 'POST' && target) {
          response = await generate(request, target, auth.token);
        } else {
          throw new GatewayError('not_found', `No such endpoint: ${request.method} ${path}`);
        }
      }
      for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
      return response;
    } catch (error) {
      const gatewayError = toGatewayError(error);
      return errorResponse(
        format,
        new GatewayError(
          gatewayError.type,
          cleanErrorMessage(gatewayError.message, 500),
          gatewayError.retryAfterSeconds,
        ),
        cors,
      );
    }
  };
}
