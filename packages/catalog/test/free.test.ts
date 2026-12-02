// SPDX-License-Identifier: Apache-2.0
import { needsPaidPlan } from '@codefree/adapters';
import { describe, expect, it } from 'vitest';
import {
  buildCatalog,
  CatalogSchema,
  type FreeRule,
  FreeRuleSchema,
  freeIdsOf,
  freeListOf,
  freeStatus,
  generateSigningKey,
  modelIdsIn,
  type ProviderManifest,
  parseCatalog,
  probeFree,
  serializeCatalog,
  signCatalog,
  sizeFromId,
  verifyCatalog,
} from '../src/index.js';

const today = '2026-12-02';
const base = { source: ['https://example.com/pricing'], checked: today };
const plan = (rule: Partial<FreeRule>): FreeRule =>
  FreeRuleSchema.parse({ kind: 'plan', rule: 'all', billing_note: 'Keep billing off.', ...base, ...rule });
const model = (rule: Partial<FreeRule>): FreeRule =>
  FreeRuleSchema.parse({ kind: 'model', rule: 'named', ids: ['x'], ...base, ...rule });

describe('the free list schema', () => {
  it('refuses a rule without a source, a named rule without ids and a free plan without a billing note', () => {
    expect(FreeRuleSchema.safeParse({ kind: 'model', rule: 'all', checked: today }).success).toBe(false);
    expect(FreeRuleSchema.safeParse({ kind: 'model', rule: 'all', source: [], checked: today }).success).toBe(
      false,
    );
    expect(
      FreeRuleSchema.safeParse({ kind: 'model', rule: 'all', source: ['http://example.com'], checked: today })
        .success,
    ).toBe(false);
    expect(FreeRuleSchema.safeParse({ kind: 'model', rule: 'named', ...base }).success).toBe(false);
    expect(FreeRuleSchema.safeParse({ kind: 'plan', rule: 'all', ...base }).success).toBe(false);
    expect(FreeRuleSchema.safeParse({ kind: 'model', rule: 'all', ...base }).success).toBe(true);
  });
});

describe('freeStatus', () => {
  it('applies each rule, the exclusions and both kinds', () => {
    expect(freeStatus(plan({}), { id: 'a' })).toEqual({ kind: 'plan', size: 'medium' });
    expect(freeStatus(plan({ exclude: ['a*'] }), { id: 'abc' })).toBeNull();
    const zero = model({ rule: 'zero-price', ids: undefined });
    expect(freeStatus(zero, { id: 'a', pricing: { input: 0, output: 0 } })?.kind).toBe('model');
    expect(freeStatus(zero, { id: 'a' })).toBeNull();
    expect(freeStatus(zero, { id: 'a', pricing: { input: 0 } })).toBeNull();
    const named = model({ ids: ['*:free', 'GLM-4.7-Flash'] });
    expect(freeStatus(named, { id: 'vendor/m:free' })?.kind).toBe('model');
    expect(freeStatus(named, { id: 'glm-4.7-flash' })?.kind).toBe('model');
    expect(freeStatus(named, { id: 'vendor/m' })).toBeNull();
    expect(freeStatus(undefined, { id: 'a' })).toBeNull();
  });

  it('never makes a free model of one priced above zero, while a free plan ignores the paid plan prices', () => {
    expect(freeStatus(model({ ids: ['m'] }), { id: 'm', pricing: { input: 0, output: 0.1 } })).toBeNull();
    expect(freeStatus(plan({}), { id: 'm', pricing: { input: 1, output: 2 } })?.kind).toBe('plan');
  });

  it('takes the size class from the list, else from the parameter count, else medium', () => {
    const sized = plan({ sizes: { frontier: ['*kimi*'], small: ['tiny'] } });
    expect(freeStatus(sized, { id: 'moonshot/kimi-k3' })?.size).toBe('frontier');
    expect(freeStatus(sized, { id: 'tiny' })?.size).toBe('small');
    expect(sizeFromId('nemotron-3-ultra-550b-a55b')).toBe('frontier');
    expect(sizeFromId('openai/gpt-oss-120b')).toBe('large');
    expect(sizeFromId('qwen/qwen3.8-27b')).toBe('medium');
    expect(sizeFromId('llama-3.1-8b-instant')).toBe('small');
    expect(sizeFromId('command-r7b-12-2024')).toBe('small');
    expect(sizeFromId('gemini-3.8-flash')).toBe('medium');
  });
});

const planCo: ProviderManifest = {
  id: 'plan-co',
  name: 'Plan Co',
  protocol: 'openai-chat',
  base_url: 'https://api.plan.example/v1',
  auth: { type: 'bearer' },
  discovery: { type: 'openai-models' },
};
const freeCo: ProviderManifest = {
  id: 'free-co',
  name: 'Free Co',
  protocol: 'openai-chat',
  base_url: 'https://api.free.example/v1',
  auth: { type: 'bearer' },
  discovery: { type: 'openai-models' },
};
const manifests = [planCo, freeCo];
const previous = CatalogSchema.parse({
  format: 1 as const,
  generated_at: '2026-12-01T00:00:00Z',
  providers: [
    {
      ...planCo,
      quirks: [],
      status: 'unverified' as const,
      models: [{ id: 'fast-8b' }, { id: 'big-pro' }],
    },
    {
      ...freeCo,
      quirks: [],
      status: 'unverified' as const,
      models: [
        {
          id: 'one:free',
          pricing: { input: 0, output: 0 },
          free_check: { status: 'paid' as const, checked: '2026-12-01' },
        },
        { id: 'two:free', pricing: { input: 0, output: 0 } },
        { id: 'paid', pricing: { input: 1, output: 2 } },
      ],
    },
  ],
});
const freeRules = {
  'plan-co': plan({ rule: 'named', ids: ['fast-8b'] }),
  'free-co': model({ ids: ['*:free', 'three:free'] }),
};

describe('the catalog build', () => {
  it('marks free models with kind and size, keeps paid ones hidden, adds named ids and honours probe answers', () => {
    const catalog = buildCatalog({ manifests, previous, freeRules, generatedAt: today });
    const planCo = catalog.providers.find((p) => p.id === 'plan-co');
    expect(planCo?.free?.kind).toBe('plan');
    expect(planCo?.models.find((m) => m.id === 'fast-8b')).toMatchObject({ free: 'plan', size: 'small' });
    const bigPro = planCo?.models.find((m) => m.id === 'big-pro');
    expect(bigPro).toBeDefined();
    expect(bigPro?.free).toBeUndefined();
    const freeCo = catalog.providers.find((p) => p.id === 'free-co');
    const byId = new Map(freeCo?.models.map((m) => [m.id, m]));
    expect(byId.get('one:free')?.free).toBeUndefined(); // the last probe said it needs a paid plan
    expect(byId.get('two:free')?.free).toBe('model');
    expect(byId.get('three:free')?.free).toBe('model'); // named, not yet in any list
    expect(byId.get('paid')?.free).toBeUndefined();

    const again = buildCatalog({
      manifests,
      previous: catalog,
      freeRules,
      freeChecks: { 'free-co': { 'one:free': { status: 'ok', checked: today } } },
      generatedAt: today,
    });
    const one = again.providers.find((p) => p.id === 'free-co')?.models.find((m) => m.id === 'one:free');
    expect(one).toMatchObject({ free: 'model', free_check: { status: 'ok', checked: today } });
  });

  it('refuses a rule for a provider it has no manifest for', () => {
    expect(() => buildCatalog({ manifests, freeRules: { nobody: plan({}) }, generatedAt: today })).toThrow(
      /no provider nobody/,
    );
  });

  it('signs and verifies a catalog with the free fields, and clients read them back', async () => {
    const catalog = buildCatalog({ manifests, previous, freeRules, generatedAt: today });
    const body = serializeCatalog(catalog);
    const key = await generateSigningKey();
    expect(await verifyCatalog(body, await signCatalog(body, key.privateKey), [key.publicKey])).toBe(true);
    const read = parseCatalog(body);
    expect(read?.providers.find((p) => p.id === 'plan-co')?.free?.billing_note).toBe('Keep billing off.');
    expect(
      read?.providers.find((p) => p.id === 'plan-co')?.models.find((m) => m.id === 'fast-8b')?.size,
    ).toBe('small');
  });
});

describe('the free-model probe', () => {
  const endpoint = {
    protocol: 'openai-chat' as const,
    baseUrl: 'https://api.free.example/v1',
    auth: { type: 'bearer' as const },
  };
  const answer = (status: number, body: unknown): typeof fetch =>
    (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
  const reply = {
    id: 'c1',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };

  it('records ok for an answer and paid for a "needs a paid plan" answer, and nothing for a rate limit', async () => {
    const run = (f: typeof fetch) => probeFree(endpoint, 'm', { apiKey: 'k', fetch: f, today });
    expect((await run(answer(200, reply))).result).toEqual({ status: 'ok', checked: today });
    expect((await run(answer(402, { error: { message: 'Payment required' } }))).result?.status).toBe('paid');
    expect(
      (await run(answer(403, { error: { message: 'This model requires a paid plan.' } }))).result?.status,
    ).toBe('paid');
    expect(
      (await run(answer(429, { error: { message: 'Rate limit reached, check billing' } }))).result,
    ).toBeUndefined();
    expect((await run(answer(500, { error: { message: 'boom' } }))).result).toBeUndefined();
  });

  it('reads paid-plan answers without mistaking waits or bad requests for them', () => {
    expect(needsPaidPlan(402, '')).toBe(true);
    expect(needsPaidPlan(400, 'Insufficient balance')).toBe(true);
    expect(needsPaidPlan(403, 'Model not available on the free tier')).toBe(true);
    expect(needsPaidPlan(429, 'quota exceeded, see billing')).toBe(false);
    expect(needsPaidPlan(400, 'messages must not be empty')).toBe(false);
    expect(needsPaidPlan(undefined, 'billing')).toBe(false);
  });
});

describe('the server free list (ADR-047)', () => {
  it('keeps providers with a rule, and finds free ids in a model list without parsing it all', () => {
    const catalog = buildCatalog({ manifests, previous, freeRules, generatedAt: today });
    const list = freeListOf(catalog);
    expect(list.providers.map((p) => p.id).sort()).toEqual(['free-co', 'plan-co']);
    const freeCo = list.providers.find((p) => p.id === 'free-co');
    if (!freeCo) throw new Error('no free-co');
    const text = JSON.stringify({
      data: [
        { id: 'two:free', hugging_face_id: 'x/y' },
        { id: 'one:free' },
        { id: 'brand-new:free' },
        { id: 'paid' },
        { id: 'models/three:free' },
      ],
    });
    const ids = modelIdsIn(text);
    expect(ids).toEqual(['two:free', 'one:free', 'brand-new:free', 'paid', 'three:free']);
    // one:free's last probe said it needs a paid plan, so the catalog hides it; paid is no :free model.
    expect(freeIdsOf(freeCo, ids)).toEqual(['two:free', 'brand-new:free', 'three:free']);
  });

  it('reads the largest list in a few milliseconds', () => {
    const big = JSON.stringify({
      data: Array.from({ length: 6000 }, (_, i) => ({
        id: `vendor/model-${i}${i % 3 === 0 ? ':free' : ''}`,
        description: 'x'.repeat(250),
        pricing: { prompt: '0.000001', completion: '0.000002' },
      })),
    });
    expect(big.length).toBeGreaterThan(1_900_000);
    const freeCo = freeListOf(
      buildCatalog({ manifests, previous, freeRules, generatedAt: today }),
    ).providers.find((p) => p.id === 'free-co');
    if (!freeCo) throw new Error('no free-co');
    // The best of five runs, against a loose bound: on a busy machine (the whole suite at once) timing is rough, but a
    // scan that backtracks or parses everything would take far longer than this.
    let best = Number.POSITIVE_INFINITY;
    let free: string[] = [];
    for (let i = 0; i < 5; i++) {
      const started = performance.now();
      free = freeIdsOf(freeCo, modelIdsIn(big));
      best = Math.min(best, performance.now() - started);
    }
    expect(free).toHaveLength(500); // capped
    expect(best).toBeLessThan(400);
  });
});
