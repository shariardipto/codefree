// SPDX-License-Identifier: Apache-2.0
// The signed catalog: build, sign, probe, and a client that loads it and rejects tampered copies.
import { fromBase64Url, toBase64Url } from '@codefree/crypto/encoding';
import { describe, expect, it } from 'vitest';
import {
  buildCatalog,
  type CachedCatalog,
  type CatalogCacheStore,
  generateSigningKey,
  loadCatalog,
  modelsFromModelsDev,
  type ProviderManifest,
  parseCatalog,
  probeCors,
  serializeCatalog,
  signCatalog,
  verifyCatalog,
} from '../src/index.js';

const manifests: ProviderManifest[] = [
  {
    id: 'zeta',
    name: 'Zeta',
    protocol: 'openai-chat',
    base_url: 'https://api.zeta.test/v1',
    auth: { type: 'bearer', key_url: 'https://zeta.test/keys' },
    discovery: { type: 'openai-models' },
    models_source: 'models.dev',
    models_dev_id: 'zeta-ai',
    browser: { cors: false, verified: '2026-11-01' },
    quirks: ['no_seed'],
    status: 'unverified',
  },
  {
    id: 'alpha-local',
    name: 'Alpha (local)',
    protocol: 'openai-chat',
    base_url: 'http://localhost:9999/v1',
    local: true,
    auth: { type: 'none' },
    discovery: { type: 'openai-models' },
    models_source: 'discovery',
    status: 'unverified',
  },
];

const modelsDev = {
  'zeta-ai': {
    id: 'zeta-ai',
    models: {
      'zeta-large': {
        id: 'zeta-large',
        name: 'Zeta Large',
        tool_call: true,
        reasoning: false,
        modalities: { input: ['text', 'image'], output: ['text'] },
        cost: { input: 0.5, output: 1.5, cache_read: 0.05 },
        limit: { context: 131072, output: 8192 },
        release_date: '2026-01-01',
      },
      'zeta-small': { tool_call: false, limit: { context: 32768, output: -1 }, cost: { input: 'free' } },
      broken: 'not a model',
    },
  },
};

const NOW = Date.UTC(2026, 10, 29, 3, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

describe('signatures', () => {
  it('verify only the exact bytes, under a trusted key', async () => {
    const key = await generateSigningKey();
    const other = await generateSigningKey();
    const body = '{"format":1}';
    const sig = await signCatalog(body, key.privateKey);
    expect(await verifyCatalog(body, sig, [key.publicKey])).toBe(true);
    expect(await verifyCatalog(`${body} `, sig, [key.publicKey])).toBe(false);
    expect(await verifyCatalog(body, sig, [other.publicKey])).toBe(false);
    expect(await verifyCatalog(body, sig, [other.publicKey, key.publicKey])).toBe(true); // during a rotation
    expect(await verifyCatalog(body, sig, [])).toBe(false);
    const flipped = toBase64Url(Uint8Array.from(fromBase64Url(sig), (b, i) => (i === 0 ? b ^ 1 : b)));
    expect(await verifyCatalog(body, flipped, [key.publicKey])).toBe(false);
    expect(await verifyCatalog(body, 'not base64!', [key.publicKey])).toBe(false);
    expect(await verifyCatalog(body, sig, ['bad key', key.publicKey])).toBe(true);
  });
});

describe('building', () => {
  it('keeps only facts from models.dev, skipping what looks wrong', () => {
    expect(modelsFromModelsDev(modelsDev, 'zeta-ai')).toEqual([
      {
        id: 'zeta-large',
        name: 'Zeta Large',
        context_window: 131072,
        max_output: 8192,
        tools: true,
        vision: true,
        reasoning: false,
        pricing: { input: 0.5, output: 1.5, cache_read: 0.05 },
      },
      { id: 'zeta-small', context_window: 32768, tools: false },
    ]);
    expect(modelsFromModelsDev(modelsDev, 'missing')).toEqual([]);
    expect(modelsFromModelsDev('nonsense', 'zeta-ai')).toEqual([]);
  });

  it('merges manifests, model facts and probe results into a stable, sorted catalog', () => {
    const probes = { zeta: { cors: true, verified: '2026-11-29' } };
    const catalog = buildCatalog({ manifests, modelsDev, probes, generatedAt: '2026-11-29T03:00:00.000Z' });
    expect(catalog.providers.map((p) => p.id)).toEqual(['alpha-local', 'zeta']);
    expect(catalog.providers[1]).toMatchObject({
      browser: { cors: true, verified: '2026-11-29' },
      quirks: ['no_seed'],
      models: [{ id: 'zeta-large' }, { id: 'zeta-small' }],
    });
    expect(catalog.providers[0]).toMatchObject({ local: true, models: [] });
    const text = serializeCatalog(catalog);
    expect(
      serializeCatalog(buildCatalog({ manifests, modelsDev, probes, generatedAt: catalog.generated_at })),
    ).toBe(text);
    expect(parseCatalog(text)).toEqual(catalog);

    // models.dev down: the last good catalog's model lists stand in.
    const offline = buildCatalog({ manifests, previous: catalog, generatedAt: '2026-11-30T03:00:00.000Z' });
    expect(offline.providers[1]?.models).toEqual(catalog.providers[1]?.models);
    expect(offline.providers[1]?.browser).toEqual({ cors: false, verified: '2026-11-01' });
  });

  it('adds a manifest’s embedding models with their vector size, replacing a listed model of the same id', () => {
    const withEmbeddings: ProviderManifest = {
      ...(manifests[0] as ProviderManifest),
      embedding_models: [
        { id: 'zeta-embed', dimensions: 1024, context_window: 8192 },
        { id: 'zeta-small', dimensions: 256 },
      ],
    };
    const catalog = buildCatalog({
      manifests: [withEmbeddings],
      modelsDev,
      generatedAt: '2026-11-30T03:00:00.000Z',
    });
    const models = catalog.providers[0]?.models ?? [];
    expect(models.map((m) => m.id)).toEqual(['zeta-embed', 'zeta-large', 'zeta-small']);
    expect(models.find((m) => m.id === 'zeta-embed')).toEqual({
      id: 'zeta-embed',
      context_window: 8192,
      embedding: true,
      dimensions: 1024,
    });
    expect(models.find((m) => m.id === 'zeta-small')).toEqual({
      id: 'zeta-small',
      embedding: true,
      dimensions: 256,
    });
    // Without models.dev, the last catalog's chat models stand in, and the embeddings still come from the manifest.
    const offline = buildCatalog({
      manifests: [withEmbeddings],
      previous: catalog,
      generatedAt: '2026-12-01T03:00:00.000Z',
    });
    expect(offline.providers[0]?.models).toEqual(models);
  });

  it('fails the build on a manifest clients would reject', () => {
    const bad = { ...manifests[0], status: 'maybe' } as unknown as ProviderManifest;
    expect(() => buildCatalog({ manifests: [bad], generatedAt: 'x' })).toThrow();
  });
});

describe('the CORS probe', () => {
  const origin = 'https://codefree.example.dev';
  const answer =
    (headers: Record<string, string>, status = 204): typeof fetch =>
    async () =>
      new Response(null, { status, headers });
  const target = (over: Partial<ProviderManifest> = {}) => ({
    ...(manifests[0] as ProviderManifest),
    ...over,
  });

  it('reads the preflight answer', async () => {
    let sent: Request | undefined;
    const ok: typeof fetch = async (input, init) => {
      sent = new Request(input, init);
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'Authorization, Content-Type',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
        },
      });
    };
    expect(await probeCors(target(), ok, { origin, today: '2026-11-29' })).toEqual({
      cors: true,
      verified: '2026-11-29',
    });
    expect(sent?.method).toBe('OPTIONS');
    expect(sent?.url).toBe('https://api.zeta.test/v1/chat/completions');
    expect(sent?.headers.get('access-control-request-headers')).toBe('authorization,content-type');

    // `*` doesn't cover Authorization; the wrong origin isn't CORS either.
    const star = answer({ 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' });
    expect(await probeCors(target(), star, { origin, today: 'd' })).toMatchObject({ cors: false });
    const elsewhere = answer({
      'access-control-allow-origin': 'https://other.test',
      'access-control-allow-headers': 'authorization,content-type',
    });
    expect(await probeCors(target(), elsewhere, { origin, today: 'd' })).toMatchObject({ cors: false });
  });

  it('asks for the headers a protocol needs, and skips what it cannot probe', async () => {
    const anthropic = target({ protocol: 'anthropic-messages', auth: { type: 'header', name: 'x-api-key' } });
    let requested = '';
    const record: typeof fetch = async (input, init) => {
      requested = new Request(input, init).headers.get('access-control-request-headers') ?? '';
      return new Response(null, {
        status: 200,
        headers: { 'access-control-allow-origin': origin, 'access-control-allow-headers': requested },
      });
    };
    expect(await probeCors(anthropic, record, { origin, today: 'd' })).toEqual({
      cors: true,
      extra_headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
      verified: 'd',
    });
    expect(requested).toBe(
      'anthropic-dangerous-direct-browser-access,anthropic-version,content-type,x-api-key',
    );

    const never: typeof fetch = async () => {
      throw new Error('must not be called');
    };
    expect(await probeCors(manifests[1] as ProviderManifest, never, { origin, today: 'd' })).toBeUndefined();
    expect(
      await probeCors(target({ base_url: 'https://x.test/{account}/v1' }), never, { origin, today: 'd' }),
    ).toBe(undefined);
    const down: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    expect(await probeCors(target(), down, { origin, today: 'd' })).toBeUndefined();
    expect(await probeCors(target(), answer({}, 503), { origin, today: 'd' })).toBeUndefined();
  });
});

describe('loading on a client', () => {
  async function served() {
    const key = await generateSigningKey();
    const body = serializeCatalog(
      buildCatalog({ manifests, modelsDev, generatedAt: '2026-11-29T03:00:00.000Z' }),
    );
    return { key, body, sig: await signCatalog(body, key.privateKey) };
  }

  function memoryStore(): CatalogCacheStore & { entry?: CachedCatalog } {
    const store: CatalogCacheStore & { entry?: CachedCatalog } = {
      read: async () => store.entry,
      write: async (entry) => {
        store.entry = entry;
      },
    };
    return store;
  }

  /** A static host: path → [body, etag]. Counts requests. */
  function host(files: Record<string, string>, etags: Record<string, string> = {}) {
    const calls: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      calls.push(req.url);
      const body = files[req.url];
      if (body === undefined) return new Response('not found', { status: 404 });
      const etag = etags[req.url];
      if (etag && req.headers.get('if-none-match') === etag) return new Response(null, { status: 304 });
      return new Response(body, { headers: etag ? { etag } : {} });
    };
    return { fetchFn, calls };
  }

  const PRIMARY = 'https://codefree.example.dev/catalog/v1/catalog.json';
  const MIRROR = 'https://github.example/releases/download/catalog-latest/catalog.json';

  it('fetches a signed catalog, caches it, and refreshes at most once a day', async () => {
    const { key, body, sig } = await served();
    const { fetchFn, calls } = host({ [PRIMARY]: body, [`${PRIMARY}.sig`]: sig }, { [PRIMARY]: '"v1"' });
    const store = memoryStore();
    let now = NOW;
    const load = () =>
      loadCatalog({
        urls: [PRIMARY, MIRROR],
        fetch: fetchFn,
        store,
        now: () => now,
        publicKeys: [key.publicKey],
      });

    const first = await load();
    expect(first).toMatchObject({ source: 'network', fetchedAt: NOW });
    expect(first.catalog?.providers.map((p) => p.id)).toEqual(['alpha-local', 'zeta']);
    expect(calls).toEqual([PRIMARY, `${PRIMARY}.sig`]);

    now += DAY - 1;
    expect(await load()).toMatchObject({ source: 'cache', fetchedAt: NOW });
    expect(calls).toHaveLength(2); // nothing fetched within a day

    now += 2;
    expect(await load()).toMatchObject({ source: 'cache', fetchedAt: now }); // 304: the same copy, re-dated
    expect(calls).toHaveLength(3);
  });

  it('rejects tampered copies: from the server, from the mirror, and in its own cache', async () => {
    const { key, body, sig } = await served();
    const tampered = body.replace('"zeta-large"', '"zeta-evil"');
    const keys = [key.publicKey];

    // The static asset was changed: the mirror's good copy is used.
    const mirrored = host({
      [PRIMARY]: tampered,
      [`${PRIMARY}.sig`]: sig,
      [MIRROR]: body,
      [`${MIRROR}.sig`]: sig,
    });
    const fromMirror = await loadCatalog({
      urls: [PRIMARY, MIRROR],
      fetch: mirrored.fetchFn,
      now: () => NOW,
      publicKeys: keys,
    });
    expect(fromMirror).toMatchObject({ source: 'network' });
    expect(JSON.stringify(fromMirror.catalog)).not.toContain('zeta-evil');

    // Both changed: the last good copy stays, and the problem is reported.
    const store = memoryStore();
    store.entry = { body, signature: sig, etag: null, fetchedAt: NOW - 2 * DAY };
    const bad = host({
      [PRIMARY]: tampered,
      [`${PRIMARY}.sig`]: sig,
      [MIRROR]: tampered,
      [`${MIRROR}.sig`]: sig,
    });
    const kept = await loadCatalog({
      urls: [PRIMARY, MIRROR],
      fetch: bad.fetchFn,
      store,
      now: () => NOW,
      publicKeys: keys,
    });
    expect(kept).toMatchObject({ source: 'cache', problem: 'bad_signature', fetchedAt: NOW - 2 * DAY });
    expect(store.entry.body).toBe(body);

    // Nothing good anywhere: no catalog at all, rather than an unsigned one.
    const none = await loadCatalog({
      urls: [PRIMARY, MIRROR],
      fetch: bad.fetchFn,
      now: () => NOW,
      publicKeys: keys,
    });
    expect(none).toEqual({ catalog: null, source: 'none', problem: 'bad_signature' });

    // A cached copy edited on disk is ignored too.
    const edited = memoryStore();
    edited.entry = { body: tampered, signature: sig, etag: null, fetchedAt: NOW };
    const offline = host({});
    expect(
      await loadCatalog({
        urls: [PRIMARY],
        fetch: offline.fetchFn,
        store: edited,
        now: () => NOW,
        publicKeys: keys,
      }),
    ).toEqual({ catalog: null, source: 'none', problem: 'unreachable' });

    // A missing signature, a single-page-app fallback page, and no trusted key are all rejections.
    const spa = host({ [PRIMARY]: '<!doctype html>', [`${PRIMARY}.sig`]: '<!doctype html>' });
    expect(
      (await loadCatalog({ urls: [PRIMARY], fetch: spa.fetchFn, now: () => NOW, publicKeys: keys })).catalog,
    ).toBe(null);
    const good = host({ [PRIMARY]: body, [`${PRIMARY}.sig`]: sig });
    expect(
      (await loadCatalog({ urls: [PRIMARY], fetch: good.fetchFn, now: () => NOW, publicKeys: [] })).catalog,
    ).toBe(null);
  });
});
