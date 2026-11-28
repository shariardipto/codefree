// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { HttpSyncTransport, TransportError } from '../src/index.js';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function transport(respond: (req: Request) => Response | Promise<Response>, token = 'tok') {
  const seen: Request[] = [];
  const t = new HttpSyncTransport({
    baseUrl: 'https://api.example',
    token: () => token,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      seen.push(req);
      return respond(req);
    }) as typeof fetch,
  });
  return { t, seen };
}

describe('HttpSyncTransport', () => {
  it('pulls and pushes with the bearer token, and validates what comes back', async () => {
    const { t, seen } = transport((req) =>
      req.method === 'GET'
        ? json(200, { rev: 4, items: [], more: false, reset: false })
        : json(200, {
            rev: 5,
            results: [{ item_id: '00000000-0000-4000-8000-000000000001', status: 'ok', rev: 5 }],
          }),
    );
    expect(await t.pull(3)).toEqual({ rev: 4, items: [], more: false, reset: false });
    const pushed = await t.push([
      { item_id: '00000000-0000-4000-8000-000000000001', updated_at: 1, deleted: false, ciphertext: 'AQ' },
    ]);
    expect(pushed.rev).toBe(5);
    expect(seen.map((r) => `${r.method} ${r.url} ${r.headers.get('authorization')}`)).toEqual([
      'GET https://api.example/api/v1/sync/pull?since=3 Bearer tok',
      'POST https://api.example/api/v1/sync/push Bearer tok',
    ]);
    expect(await seen[1]?.json()).toMatchObject({ items: [{ ciphertext: 'AQ' }] });
  });

  it('turns API errors into TransportError with status, code and retry_after', async () => {
    const { t } = transport(() =>
      json(429, { error: { code: 'daily_quota', message: 'Daily quota reached', retry_after: 3600 } }),
    );
    const err = await t.pull(0).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportError);
    expect(err).toMatchObject({
      status: 429,
      code: 'daily_quota',
      retryAfterSeconds: 3600,
      message: 'Daily quota reached',
    });
    const fromHeader = transport(
      () => new Response('busy', { status: 503, headers: { 'retry-after': '12' } }),
    );
    expect(await fromHeader.t.pull(0).catch((e: unknown) => e)).toMatchObject({
      status: 503,
      retryAfterSeconds: 12,
    });
  });

  it('reports network failures and responses it cannot trust', async () => {
    const offline = transport(() => {
      throw new TypeError('fetch failed');
    });
    expect(await offline.t.pull(0).catch((e: unknown) => e)).toMatchObject({ status: undefined });
    const bad = transport(() => json(200, { rev: -1, items: 'nope' }));
    expect(await bad.t.pull(0).catch((e: unknown) => e)).toMatchObject({ code: 'bad_response' });
  });
});
