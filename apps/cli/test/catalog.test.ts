// SPDX-License-Identifier: Apache-2.0
// The CLI and the signed catalog (doc/04-gateway.md, catalog): facts for new models, and tampered copies refused.
import { parseCatalog } from '@codefree/catalog';
import { afterAll, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/index.js';
import { loadLocalKeys } from '../src/local-key.js';
import { loadResolverData } from '../src/resolver-data.js';
import { createWorld, GROQ_KEY, signedCatalog } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

type ModelRow = { model: string; context_window: number; tools: boolean; assumed: boolean };
const facts = (rows: ModelRow[]) =>
  Object.fromEntries(rows.map((r) => [r.model, { context: r.context_window, assumed: r.assumed }]));

describe('the catalog on a machine', () => {
  it('gives new models the signed catalog facts, and assumes only what it does not know', async () => {
    const a = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
    expect(await a.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await a.run('models', '--json')).toBe(ExitCode.ok);
    expect(facts(a.io.json())).toEqual({
      'qwen-coder': { context: 131_072, assumed: false },
      'llama-3.3-70b': { context: 128_000, assumed: true },
    });
    expect(await a.run('catalog', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ source: 'cache', providers: 1, models: 1, problem: null });
    expect(await a.run('models')).toBe(ExitCode.ok);
    expect(a.io.stdout.at(-1)).toContain(
      'groq/llama-3.3-70b  free plan  (facts assumed: not in the catalog yet)',
    );
  });

  it('refuses a tampered catalog, then takes the next good one with --refresh', async () => {
    const good = { ...world.catalog };
    world.catalog.body = good.body.replace('131072', '999999999'); // the signature no longer matches
    const b = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
    expect(await b.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    // Without a good catalog no model is known to be free, so none is listed or routed (ADR-045).
    expect(await b.run('models', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([]);
    expect(await b.run('catalog', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ source: 'none', providers: 0, problem: 'bad_signature' });
    expect(await b.run('doctor', '--json')).toBe(ExitCode.error);
    expect(b.io.json()).toMatchObject({
      checks: expect.arrayContaining([expect.objectContaining({ check: 'catalog', ok: false })]),
    });

    // A signature from another key is refused the same way.
    const forged = await signedCatalog(65_536);
    world.catalog.body = forged.body;
    world.catalog.sig = good.sig;
    expect(await b.run('catalog', '--refresh', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ source: 'none', problem: 'bad_signature', updated_models: 0 });

    // The real catalog is back: --refresh replaces assumed facts it now knows, and leaves the rest.
    Object.assign(world.catalog, good);
    expect(await b.run('catalog', '--refresh', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ source: 'network', providers: 1, problem: null, updated_models: 1 });
    expect(await b.run('models', '--json')).toBe(ExitCode.ok);
    expect(facts(b.io.json())).toEqual({
      'qwen-coder': { context: 131_072, assumed: false },
      'llama-3.3-70b': { context: 128_000, assumed: true },
    });
  });

  it('routes by the weekly tool-calling probe: broken tool calling is left out of tool requests, verified ranks first', async () => {
    const a = world.device({
      interactive: false,
      stdin: `${GROQ_KEY}
`,
    });
    expect(await a.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    const catalog = parseCatalog((await signedCatalog()).body);
    const groq = catalog?.providers.find((p) => p.id === 'groq');
    if (!catalog || !groq) throw new Error('no groq in the test catalog');
    groq.models = [
      {
        ...(groq.models[0] as (typeof groq.models)[number]),
        tool_calling: { status: 'broken', checked: '2026-11-30' },
      },
      {
        id: 'llama-3.3-70b',
        tools: true,
        free: 'plan',
        tool_calling: { status: 'verified', checked: '2026-11-30' },
      },
    ];
    const data = await loadResolverData(a.db, await loadLocalKeys(a.services), catalog);
    const facts = Object.fromEntries(
      (data.connections[0]?.models ?? []).map((m) => [m.id, { tools: m.tools, toolSkill: m.toolSkill }]),
    );
    expect(facts).toEqual({
      'llama-3.3-70b': { tools: true, toolSkill: 1 },
      'qwen-coder': { tools: false, toolSkill: 0 },
    });
    // Without probe results, the connection's own facts stand.
    const plain = await loadResolverData(a.db, await loadLocalKeys(a.services));
    expect(plain.connections[0]?.models.map((m) => [m.id, m.tools, m.toolSkill])).toEqual([
      ['llama-3.3-70b', true, undefined],
      ['qwen-coder', true, undefined],
    ]);
  });

  it('connects and routes only free models: no free rule is refused, a paid model by name gets a 403 (ADR-045)', async () => {
    Object.assign(
      world.catalog,
      await signedCatalog(131_072, undefined, {}, { groqIds: ['qwen-coder'], withPaidProvider: true }),
    );
    try {
      const d = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
      expect(await d.run('providers', 'add', 'cerebras', '--key-stdin', '--json')).toBe(ExitCode.usage);
      expect(d.io.json()).toMatchObject({ error: { code: 'not_free' } });
      expect(await d.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
      expect(d.io.stdout.join('\n')).toContain('Keep billing off.');
      expect(await d.run('models', '--json')).toBe(ExitCode.ok);
      expect(d.io.json()).toEqual([expect.objectContaining({ model: 'qwen-coder', free: 'plan' })]);
      expect(await d.run('chat', 'hello', '--model', 'groq/llama-3.3-70b', '--json')).toBe(ExitCode.error);
      expect(d.io.json()).toMatchObject({ error: { message: expect.stringContaining('paid model') } });
    } finally {
      Object.assign(world.catalog, await signedCatalog());
    }
  });

  it('skips a provider the nightly probe disabled, and says so in providers list, doctor and the gateway', async () => {
    const detail = 'HTTP 404 from https://api.groq.com/openai/v1/models';
    Object.assign(world.catalog, await signedCatalog(131_072, { ok: false, checked: '2026-11-30', detail }));
    try {
      const d = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
      expect(await d.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
      expect(await d.run('providers', 'list', '--json')).toBe(ExitCode.ok);
      expect(d.io.json()).toEqual([
        expect.objectContaining({ label: 'Groq', disabled: { since: '2026-11-30', detail } }),
      ]);
      expect(await d.run('doctor', '--json')).toBe(ExitCode.error);
      expect(d.io.json<{ checks: unknown[] }>().checks).toContainEqual({
        check: 'providers',
        ok: false,
        detail: `disabled by the nightly probe: Groq since 2026-11-30 (${detail})`,
      });
      expect(await d.run('chat', 'hello', '--model', 'groq/qwen-coder', '--json')).toBe(ExitCode.error);
      expect(d.io.json()).toMatchObject({
        error: { message: 'No route fits this request: 1 is disabled by the nightly probe.' },
      });
    } finally {
      Object.assign(world.catalog, await signedCatalog());
    }
  });

  it('marks models that fill in the middle, from the provider directory the CLI carries', async () => {
    const d = world.device({
      interactive: false,
      stdin: `${GROQ_KEY}
`,
    });
    expect(await d.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await d.run('providers', 'add', 'ollama', '--model', 'qwen2.5-coder', '--no-test')).toBe(
      ExitCode.ok,
    );
    const data = await loadResolverData(d.db, await loadLocalKeys(d.services));
    const fim = Object.fromEntries(
      data.connections.map((c) => [
        c.provider,
        { style: c.fimStyle, fim: c.models.map((m) => [m.id, m.fim ?? false]) },
      ]),
    );
    expect(fim.ollama).toEqual({ style: 'suffix', fim: [['qwen2.5-coder', true]] });
    expect(fim.groq?.style).toBeUndefined();
  });

  it('marks media models from the provider directory, so only media requests reach them', async () => {
    const d = world.device({
      interactive: false,
      stdin: `${GROQ_KEY}
`,
    });
    expect(
      await d.run(
        'providers',
        'add',
        'groq',
        '--key-stdin',
        '--model',
        'qwen-coder',
        '--model',
        'whisper-large-v3',
      ),
    ).toBe(ExitCode.ok);
    const data = await loadResolverData(d.db, await loadLocalKeys(d.services));
    expect(data.connections[0]?.models.map((m) => [m.id, m.media])).toEqual([
      ['qwen-coder', undefined],
      ['whisper-large-v3', 'transcription'],
    ]);
  });
});
