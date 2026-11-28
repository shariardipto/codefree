// SPDX-License-Identifier: Apache-2.0
// SyncTransport over the hosted API (doc/08-data-api.md). REVIEW REQUIRED.
// Failures become TransportError carrying the server's status, error code and retry_after: what the engine's backoff
// reads. Responses are validated, so a broken or hostile server can't put malformed records into the store.
import {
  type PullResponse,
  PullResponse as PullSchema,
  type PushItem,
  type PushResponse,
  PushResponse as PushSchema,
} from '../wire.js';
import { type SyncTransport, TransportError } from './engine.js';

export interface HttpSyncTransportOptions {
  /** The API origin, e.g. https://codefree.shariardipto.workers.dev */
  baseUrl: string;
  /** A bearer token for CLI, IDE and desktop sessions. The web app omits it and sends its cookie. */
  token?: () => string | undefined | Promise<string | undefined>;
  fetch?: typeof fetch;
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown; retry_after?: unknown };
}

export class HttpSyncTransport implements SyncTransport {
  constructor(private readonly options: HttpSyncTransportOptions) {}

  pull(since: number): Promise<PullResponse> {
    return this.call(`/api/v1/sync/pull?since=${since}`, { method: 'GET' }, (body) => PullSchema.parse(body));
  }

  push(items: PushItem[]): Promise<PushResponse> {
    return this.call(
      '/api/v1/sync/push',
      { method: 'POST', body: JSON.stringify({ items }), headers: { 'content-type': 'application/json' } },
      (body) => PushSchema.parse(body),
    );
  }

  private async call<T>(path: string, init: RequestInit, parse: (body: unknown) => T): Promise<T> {
    const headers = new Headers(init.headers);
    const token = await this.options.token?.();
    if (token) headers.set('authorization', `Bearer ${token}`);
    const url = new URL(path, this.options.baseUrl).toString();
    let res: Response;
    try {
      res = await (this.options.fetch ?? fetch)(url, { ...init, headers, credentials: 'include' });
    } catch (error) {
      throw new TransportError(`Network error: ${error instanceof Error ? error.message : String(error)}`);
    }
    const body: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const err = (body as ErrorBody | undefined)?.error;
      const header = Number(res.headers.get('retry-after'));
      const retryAfter =
        typeof err?.retry_after === 'number'
          ? err.retry_after
          : Number.isFinite(header) && header > 0
            ? header
            : undefined;
      throw new TransportError(
        typeof err?.message === 'string' ? err.message : `HTTP ${res.status}`,
        res.status,
        typeof err?.code === 'string' ? err.code : undefined,
        retryAfter,
      );
    }
    try {
      return parse(body);
    } catch {
      throw new TransportError(
        'The server sent a response this client does not understand.',
        res.status,
        'bad_response',
      );
    }
  }
}
