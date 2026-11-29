// SPDX-License-Identifier: Apache-2.0
// The hosted API, as the CLI uses it (doc/08-data-api.md). HTTP failures become CliErrors with the right exit code.
import { DEFAULT_API_URL, DISCOVERY_URL, isBelowMinClient, parseEndpoints } from '@codefree/shared';
import { flag, type ParsedArgs } from './args.js';
import { CliError, ExitCode, signInRequired } from './errors.js';
import { getMeta, setMeta } from './local.js';
import type { Services } from './services.js';

/** The CLI's client id for the device grant (packages/auth CLI_CLIENT_ID). */
export const CLI_CLIENT_ID = 'codefree-cli';
const ENDPOINTS_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The API address (doc/09-hosting.md, discovery): --server, then CODEFREE_SERVER, then the server this install
 * signed in to, then the discovery file (cached for a day), then the built-in default.
 */
export async function resolveServer(services: Services, args: ParsedArgs): Promise<string> {
  const explicit = flag(args, 'server') ?? services.env.CODEFREE_SERVER;
  if (explicit) return explicit.replace(/\/+$/, '');
  const db = await services.db();
  const saved = await getMeta<string>(db, 'server_url');
  if (saved) return saved;
  const cached = await getMeta<{ api: string; fetchedAt: number }>(db, 'endpoints');
  if (cached && services.clock.now() - cached.fetchedAt < ENDPOINTS_TTL_MS) return cached.api;
  try {
    const res = await services.fetch(DISCOVERY_URL, { signal: AbortSignal.timeout(5_000) });
    if (res.ok) {
      const endpoints = parseEndpoints(await res.json());
      if (!endpoints) throw new Error('bad discovery file');
      if (isBelowMinClient(services.version, endpoints.min_client)) {
        services.io.err(
          `This Codefree CLI is older than the server supports (${endpoints.min_client}). Please update.`,
        );
      }
      if (endpoints.notice) services.io.err(endpoints.notice);
      await setMeta(db, 'endpoints', {
        api: endpoints.api,
        catalog: endpoints.catalog,
        catalog_mirror: endpoints.catalog_mirror,
        fetchedAt: services.clock.now(),
      });
      return endpoints.api;
    }
  } catch {
    // Offline or blocked: use the cache or the default.
  }
  return cached?.api ?? DEFAULT_API_URL;
}

export interface ApiResult<T> {
  status: number;
  body: T;
}

export class ApiClient {
  constructor(
    readonly baseUrl: string,
    private readonly services: Services,
    private readonly token?: string,
  ) {}

  /** Calls the API; returns the parsed body for 2xx, and for the statuses listed in `pass`. */
  async call<T>(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
    pass: number[] = [],
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = {
      'user-agent': `codefree-cli/${this.services.version} (${this.services.platform}; ${typeof process === 'undefined' ? 'unknown' : process.arch})`,
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    };
    let res: Response;
    try {
      res = await this.services.fetch(new URL(path, `${this.baseUrl}/`).toString(), {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    } catch (error) {
      throw new CliError(
        `Can't reach ${this.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
        ExitCode.error,
        'network',
      );
    }
    const body = (await res.json().catch(() => ({}))) as T & {
      error?: { code?: string; message?: string } | string;
    };
    if (res.ok || pass.includes(res.status)) return { status: res.status, body };
    const err = typeof body.error === 'object' ? body.error : undefined;
    const message = err?.message ?? (typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
    if (res.status === 401) throw signInRequired();
    if (res.status === 429) throw new CliError(message, ExitCode.quotaOrPaused, err?.code ?? 'rate_limited');
    throw new CliError(message, ExitCode.error, err?.code ?? `http_${res.status}`);
  }
}
