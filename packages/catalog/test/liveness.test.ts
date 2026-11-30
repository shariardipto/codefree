// SPDX-License-Identifier: Apache-2.0
// The nightly provider probe (doc/04-gateway.md, catalog; Gate D1.2): with no key, a provider passes when it answers
// like an API and fails when it doesn't; a failure is tried once more; and the catalog build disables a provider the
// night it fails and enables it the night it passes again.
import { describe, expect, it } from 'vitest';
import {
  buildCatalog,
  isDisabled,
  type LivenessTarget,
  nextLiveness,
  type ProviderManifest,
  probeLiveness,
} from '../src/index.js';

const today = '2026-12-01';
const target = (extra: Partial<LivenessTarget> = {}): LivenessTarget => ({
  protocol: 'openai-chat',
  base_url: 'https://api.zeta.test/v1',
  auth: { type: 'bearer' },
  discovery: { type: 'openai-models' },
  ...extra,
});

/** A provider that answers each request with the next reply in `replies`. */
function provider(...replies: Array<Response | Error>) {
  const asked: Array<{ method: string; url: string; body: string | null; key: string | null }> = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    asked.push({
      method: request.method,
      url: request.url,
      body: request.method === 'GET' ? null : await request.text(),
      key: request.headers.get('authorization'),
    });
    const next = replies.shift() ?? new Error('no more replies');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetchFn, asked };
}

const json = (status: number, body: unknown = { error: { message: 'Missing API key' } }) =>
  Response.json(body, { status });
const probe = (t: LivenessTarget, fetchFn: typeof fetch) =>
  probeLiveness(t, fetchFn, { today, retryAfterMs: 0 });

describe('the provider probe', () => {
  it('passes an API that answers, with or without wanting a key, whatever its error body', async () => {
    const replies: Array<[string, () => Response]> = [
      ['a JSON model list', () => json(200, { object: 'list', data: [] })],
      ['a JSON 401', () => json(401)],
      ['a plain-text 401', () => new Response('Missing API key', { status: 401 })],
      ['an empty 403', () => new Response(null, { status: 403 })],
      ['a 429', () => new Response('slow down', { status: 429 })],
    ];
    for (const [what, reply] of replies) {
      const p = provider(reply());
      expect(await probe(target(), p.fetchFn), what).toMatchObject({ ok: true, checked: today });
      // One GET of the model list, and never a key.
      expect(p.asked).toEqual([
        { method: 'GET', url: 'https://api.zeta.test/v1/models', body: null, key: null },
      ]);
    }
  });

  it('falls back to the chat endpoint when the model list needs a key', async () => {
    const p = provider(new Response('Not Found', { status: 404 }), json(400));
    expect(await probe(target(), p.fetchFn)).toEqual({
      ok: true,
      checked: today,
      detail: 'HTTP 400 (no model list without a key)',
    });
    expect(p.asked.map((a) => `${a.method} ${a.url}`)).toEqual([
      'GET https://api.zeta.test/v1/models',
      'POST https://api.zeta.test/v1/chat/completions',
    ]);
  });

  it('fails a missing API, a move, a server error, an HTML page or no answer, after trying twice', async () => {
    const notFound = () => new Response('Not Found', { status: 404 });
    const cases: Array<[Array<() => Response | Error>, string]> = [
      [[notFound, notFound], 'HTTP 404 from https://api.zeta.test/v1/chat/completions'],
      [
        [() => new Response(null, { status: 301, headers: { location: 'https://new.zeta.test/' } })],
        'HTTP 301 from https://api.zeta.test/v1/models: moved to https://new.zeta.test/',
      ],
      [[() => json(503)], 'HTTP 503 from https://api.zeta.test/v1/models'],
      [
        [
          () =>
            new Response('<html>Welcome</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
        ],
        'HTTP 200 from https://api.zeta.test/v1/models, but not JSON',
      ],
      [[() => new Response('<html>Bad request</html>', { status: 400 })], 'but not JSON'],
      [[() => new TypeError('fetch failed')], 'unreachable'],
    ];
    for (const [attempt, detail] of cases) {
      // The same answers on the second try.
      const p = provider(...attempt.map((f) => f()), ...attempt.map((f) => f()));
      const result = await probe(target(), p.fetchFn);
      expect(result?.ok, detail).toBe(false);
      expect(result?.detail).toContain(detail);
      expect(p.asked).toHaveLength(attempt.length * 2);
    }
    // A failure that passes on the second try passes.
    const flaky = provider(json(502), json(401));
    expect(await probe(target(), flaky.fetchFn)).toMatchObject({ ok: true });
  });

  it('asks an API without a model list with an empty request, and skips what it can’t reach', async () => {
    const chat = provider(json(400));
    expect(await probe(target({ discovery: { type: 'none' } }), chat.fetchFn)).toMatchObject({ ok: true });
    expect(chat.asked[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.zeta.test/v1/chat/completions',
      body: '{}',
    });
    // An API that accepts the empty request, in plain text, is there too.
    const accepting = provider(
      new Response('OK', { status: 200, headers: { 'content-type': 'text/plain' } }),
    );
    expect(await probe(target({ discovery: { type: 'none' } }), accepting.fetchFn)).toMatchObject({
      ok: true,
    });
    const embeddings = provider(json(401));
    await probe(target({ discovery: { type: 'none' }, embeddingsOnly: true }), embeddings.fetchFn);
    expect(embeddings.asked[0]?.url).toBe('https://api.zeta.test/v1/embeddings');

    const never = provider();
    expect(await probe(target({ local: true }), never.fetchFn)).toBeUndefined();
    expect(
      await probe(target({ base_url: 'https://{resource}.example.com/v1' }), never.fetchFn),
    ).toBeUndefined();
    expect(never.asked).toEqual([]);
  });

  it('keeps the night a failing streak began', () => {
    const failed = (checked: string) => ({ ok: false, checked, detail: 'HTTP 404' });
    expect(nextLiveness(undefined, failed('2026-12-01'))).toEqual({
      ...failed('2026-12-01'),
      since: '2026-12-01',
    });
    expect(nextLiveness({ ...failed('2026-12-01'), since: '2026-12-01' }, failed('2026-12-02'))).toEqual({
      ...failed('2026-12-02'),
      since: '2026-12-01',
    });
    expect(
      nextLiveness({ ...failed('2026-12-02'), since: '2026-12-01' }, { ok: true, checked: '2026-12-03' }),
    ).toEqual({
      ok: true,
      checked: '2026-12-03',
    });
    // Not probed tonight: the last result stands.
    const last = { ok: true, checked: '2026-11-30' };
    expect(nextLiveness(last, undefined)).toBe(last);
  });
});

describe('disabling in the catalog', () => {
  const manifest: ProviderManifest = {
    id: 'zeta',
    name: 'Zeta',
    protocol: 'openai-chat',
    base_url: 'https://api.zeta.test/v1',
    auth: { type: 'bearer' },
    discovery: { type: 'openai-models' },
    models_source: 'discovery',
    status: 'unverified',
  };

  it('disables a provider the night it fails, and enables it the night it passes', async () => {
    const night = async (reply: Response, date: string, previous?: ReturnType<typeof buildCatalog>) => {
      const p = provider(reply, reply.clone());
      const result = await probeLiveness(manifest, p.fetchFn, { today: date, retryAfterMs: 0 });
      return buildCatalog({
        manifests: [manifest],
        ...(previous ? { previous } : {}),
        liveness: result ? { zeta: result } : {},
        generatedAt: `${date}T03:00:00.000Z`,
      });
    };
    const first = await night(json(401), '2026-12-01');
    expect(isDisabled(first.providers[0] ?? {})).toBe(false);
    const broken = await night(new Response('gone', { status: 404 }), '2026-12-02', first);
    expect(broken.providers[0]?.probe).toMatchObject({ ok: false, since: '2026-12-02' });
    expect(isDisabled(broken.providers[0] ?? {})).toBe(true);
    const back = await night(json(200, { data: [] }), '2026-12-03', broken);
    expect(back.providers[0]?.probe).toEqual({ ok: true, checked: '2026-12-03', detail: 'HTTP 200' });
    expect(isDisabled(back.providers[0] ?? {})).toBe(false);
  });
});
