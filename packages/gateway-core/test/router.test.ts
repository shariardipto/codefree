// SPDX-License-Identifier: Apache-2.0
import type { FailureKind } from '@codefree/shared';
import { describe, expect, it } from 'vitest';
import {
  type AttemptResult,
  describeGaps,
  MemoryHealthStore,
  NoRouteError,
  planRoute,
  type Route,
  RouteFailedError,
  type RouteRequest,
  routeRequest,
  runRoute,
} from '../src/index.js';
import { seeded } from './seeded.js';

const NOW = Date.parse('2026-11-29T10:00:00Z');
const at = (t = NOW) => ({ now: t });

const route = (model: string, extra: Partial<Route> = {}): Route => ({
  keyId: extra.keyId ?? `key-${model}`,
  provider: extra.provider ?? 'prov',
  model,
  contextWindow: 128_000,
  tools: true,
  vision: false,
  jsonSchema: true,
  trainsOnInputs: false,
  costPerMTokens: 0,
  ...extra,
});
const ask: RouteRequest = { inputTokens: 1_000, maxOutputTokens: 1_000 };

class Fail extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly retryAfterMs?: number,
  ) {
    super(`provider said ${kind}`);
  }
}

/** Attempts that fail for the listed models, in order, and succeed otherwise. */
function scripted(failures: Record<string, FailureKind | Fail>) {
  const tried: string[] = [];
  const attempt = async (r: Route): Promise<AttemptResult<string>> => {
    tried.push(r.model);
    const f = failures[r.model];
    if (f) throw typeof f === 'string' ? new Fail(f) : f;
    return { value: `answer from ${r.model}`, ttftMs: 250 };
  };
  return { attempt, tried };
}

describe('planRoute: filters', () => {
  it('excludes routes that lack what the request needs, and says why', () => {
    const routes = [
      route('no-tools', { tools: false }),
      route('no-vision'),
      route('small', { contextWindow: 8_000, vision: true }),
      route('fits', { vision: true }),
    ];
    const plan = planRoute(
      routes,
      { ...ask, inputTokens: 10_000, tools: true, vision: true },
      {},
      new MemoryHealthStore(),
      at(),
    );
    expect(plan.routes.map((r) => r.model)).toEqual(['fits']);
    expect(plan.excluded.map((e) => [e.route.model, e.reason])).toEqual([
      ['no-tools', 'tools'],
      ['no-vision', 'vision'],
      ['small', 'context'],
    ]);
    expect(plan.contextNeeded).toBe(13_000);
  });

  it('applies the profile: private-only, budget and minimum context', () => {
    const routes = [
      route('trains', { trainsOnInputs: true }),
      route('unknown-policy', { trainsOnInputs: undefined }),
      route('pricey', { costPerMTokens: 15 }),
      route('short', { contextWindow: 32_000 }),
      route('ok', { contextWindow: 200_000, costPerMTokens: 0.5 }),
    ];
    const plan = planRoute(
      routes,
      ask,
      { privateOnly: true, maxCostPerMTokens: 1, minContextTokens: 100_000 },
      new MemoryHealthStore(),
      at(),
    );
    expect(plan.routes.map((r) => r.model)).toEqual(['ok']);
    expect(plan.excluded.map((e) => e.reason)).toEqual(['data_policy', 'data_policy', 'budget', 'context']);
  });

  it('leaves out routes that are cooling down or at a usage limit', () => {
    const health = new MemoryHealthStore();
    const parked = route('parked');
    const full = route('full', { limits: { rpm: 2 } });
    health.recordFailure(parked, 'rate_limited', NOW, 30_000);
    health.recordRequest(full, 10, NOW);
    health.recordRequest(full, 10, NOW);
    const plan = planRoute([parked, full, route('free')], ask, {}, health, at());
    expect(plan.routes.map((r) => r.model)).toEqual(['free']);
    expect(plan.excluded.map((e) => e.reason)).toEqual(['cooling_down', 'at_limit']);
  });

  it('names the gap instead of downgrading when nothing fits', async () => {
    const routes = [
      route('a', { tools: false }),
      route('b', { tools: false }),
      route('c', { contextWindow: 4_000 }),
    ];
    const health = new MemoryHealthStore();
    const run = routeRequest(
      routes,
      { ...ask, inputTokens: 100_000, tools: true },
      {},
      { ...scripted({}), health },
    );
    await expect(run).rejects.toThrow(NoRouteError);
    await expect(run).rejects.toThrow(
      'No route fits this request: 2 lack tool calling; 1 has too little context (it needs 121,000 tokens).',
    );
    const none = routeRequest([], ask, {}, { ...scripted({}), health });
    await expect(none).rejects.toThrow('No routes are configured for this request.');
  });
});

describe('planRoute: disabled providers', () => {
  it('skips routes on a provider the nightly probe disabled, and says so when nothing is left', () => {
    const health = new MemoryHealthStore();
    const plan = planRoute([route('down', { disabled: true }), route('up')], ask, {}, health, at());
    expect(plan.routes.map((r) => r.model)).toEqual(['up']);
    expect(plan.excluded).toEqual([
      { route: expect.objectContaining({ model: 'down' }), reason: 'disabled' },
    ]);
    const none = planRoute([route('down', { disabled: true })], ask, {}, health, at());
    expect(describeGaps(none)).toBe('No route fits this request: 1 is disabled by the nightly probe.');
  });
});

describe('planRoute: ordering', () => {
  it('ordered keeps the profile order and moves only clearly unhealthy routes back', () => {
    const health = new MemoryHealthStore();
    const [a, b, c] = [route('a'), route('b'), route('c')];
    for (let i = 0; i < 3; i++) health.recordFailure(a, 'server', NOW - 60_000 * (i + 1));
    health.recordFailure(b, 'server', NOW - 60_000); // one failure is not enough
    const plan = planRoute([a, b, c], ask, { strategy: 'ordered' }, health, at());
    expect(plan.routes.map((r) => r.model)).toEqual(['b', 'c', 'a']);
  });

  it('each strategy prefers what it weighs most (exploration off)', () => {
    const health = new MemoryHealthStore();
    const smart = route('smart', { quality: 0.95 });
    const quick = route('quick', { quality: 0.4 });
    const steady = route('steady', { quality: 0.5 });
    health.recordSuccess(quick, { ttftMs: 150, tokensPerSecond: 900 }, NOW);
    health.recordSuccess(smart, { ttftMs: 3_000, tokensPerSecond: 25 }, NOW);
    health.recordSuccess(steady, { ttftMs: 1_500, tokensPerSecond: 60 }, NOW);
    for (let i = 0; i < 20; i++) health.recordSuccess(steady, {}, NOW);
    // A minute ago, so their short cooldowns are over and only the record remains.
    for (let i = 0; i < 6; i++) {
      health.recordFailure(quick, 'server', NOW - 60_000);
      health.recordFailure(smart, 'server', NOW - 60_000);
    }
    const first = (strategy: 'quality' | 'speed' | 'reliability') =>
      planRoute([smart, quick, steady], ask, { strategy, explore: false }, health, at()).routes[0]?.model;
    expect(first('quality')).toBe('smart');
    expect(first('speed')).toBe('quick');
    expect(first('reliability')).toBe('steady');
    const custom = planRoute(
      [smart, quick, steady],
      ask,
      { strategy: { quality: 0, speed: 1, reliability: 0, headroom: 0 }, explore: false },
      health,
      at(),
    );
    expect(custom.routes[0]?.model).toBe('quick');
  });

  it('weighs measured tool-calling skill for requests with tools', () => {
    const fluent = route('fluent', { quality: 0.6, toolSkill: 0.95 });
    const clumsy = route('clumsy', { quality: 0.7, toolSkill: 0.1 });
    const plan = (tools: boolean) =>
      planRoute(
        [clumsy, fluent],
        { ...ask, tools },
        { strategy: 'quality', explore: false },
        new MemoryHealthStore(),
        at(),
      ).routes[0]?.model;
    expect(plan(false)).toBe('clumsy');
    expect(plan(true)).toBe('fluent');
  });

  it('prefers keys with headroom over keys close to their limits', () => {
    const health = new MemoryHealthStore();
    const busy = route('m', { keyId: 'busy', limits: { rpm: 10 } });
    const spare = route('m', { keyId: 'spare', limits: { rpm: 10 } });
    for (let i = 0; i < 8; i++) health.recordRequest(busy, 0, NOW);
    const plan = planRoute([busy, spare], ask, { explore: false }, health, at());
    expect(plan.routes.map((r) => r.keyId)).toEqual(['spare', 'busy']);
  });

  it('exploration still sends some traffic to a new route; without it the leader always wins', () => {
    const health = new MemoryHealthStore();
    const proven = route('proven', { quality: 0.6 });
    const fresh = route('fresh', { quality: 0.6 });
    for (let i = 0; i < 30; i++) health.recordSuccess(proven, {}, NOW);
    for (let i = 0; i < 2; i++) health.recordFailure(proven, 'server', NOW - 60_000);
    const random = seeded(7);
    let freshFirst = 0;
    for (let i = 0; i < 400; i++) {
      const plan = planRoute([proven, fresh], ask, { strategy: 'reliability' }, health, { now: NOW, random });
      if (plan.routes[0]?.model === 'fresh') freshFirst++;
    }
    expect(freshFirst).toBeGreaterThan(20);
    expect(freshFirst).toBeLessThan(200);
    const fixed = planRoute([fresh, proven], ask, { strategy: 'reliability', explore: false }, health, at());
    expect(fixed.routes[0]?.model).toBe('proven');
  });
});

describe('runRoute: failover', () => {
  const plan = (routes: Route[], health: MemoryHealthStore) =>
    planRoute(routes, ask, { strategy: 'ordered' }, health, at());

  it('fails over on a rate limit and parks the route for the wait the provider asked', async () => {
    const health = new MemoryHealthStore();
    const routes = [route('a'), route('b')];
    const { attempt, tried } = scripted({ a: new Fail('rate_limited', 30_000) });
    const out = await runRoute(plan(routes, health), ask, {}, { attempt, health, now: () => NOW });
    expect(out.value).toBe('answer from b');
    expect(tried).toEqual(['a', 'b']);
    expect(out.attempts.map((x) => [x.route.model, x.kind])).toEqual([
      ['a', 'rate_limited'],
      ['b', undefined],
    ]);
    expect(out.attempts[0]?.message).toBe('provider said rate_limited');
    expect(health.availableAt(routes[0] as Route, NOW)).toBe(NOW + 30_000);
    expect(health.latency(routes[1] as Route).ttftMs).toBe(250);
    expect(health.usage(routes[0] as Route, NOW).minute.requests).toBe(1);
  });

  it('skips the other models on a key that just failed auth', async () => {
    const health = new MemoryHealthStore();
    const routes = [route('a', { keyId: 'k1' }), route('b', { keyId: 'k1' }), route('c', { keyId: 'k2' })];
    const { attempt, tried } = scripted({ a: 'auth' });
    const out = await runRoute(plan(routes, health), ask, {}, { attempt, health, now: () => NOW });
    expect(tried).toEqual(['a', 'c']);
    expect(out.route.model).toBe('c');
  });

  it('stops at once on a failure no other route can fix', async () => {
    const health = new MemoryHealthStore();
    const { attempt, tried } = scripted({ a: 'invalid_request' });
    const run = runRoute(
      plan([route('a'), route('b')], health),
      ask,
      {},
      { attempt, health, now: () => NOW },
    );
    await expect(run).rejects.toThrow(RouteFailedError);
    await expect(run).rejects.toMatchObject({ kind: 'invalid_request', cause: expect.any(Fail) });
    expect(tried).toEqual(['a']);
  });

  it('after a context overflow, only tries routes with a larger window', async () => {
    const health = new MemoryHealthStore();
    const routes = [
      route('a', { contextWindow: 32_000 }),
      route('b', { contextWindow: 32_000 }),
      route('c', { contextWindow: 16_000 }),
      route('d', { contextWindow: 200_000 }),
    ];
    const { attempt, tried } = scripted({ a: 'context_overflow' });
    const out = await runRoute(plan(routes, health), ask, {}, { attempt, health, now: () => NOW });
    expect(tried).toEqual(['a', 'd']);
    expect(out.route.model).toBe('d');
  });

  it('respects the attempt limit (default 8, at most 20) and reports every attempt', async () => {
    const routes = Array.from({ length: 30 }, (_, i) => route(`m${i}`));
    const failing = Object.fromEntries(routes.map((r) => [r.model, 'server' as const]));
    for (const [maxAttempts, expected] of [
      [undefined, 8],
      [3, 3],
      [50, 20],
      [0, 1],
    ] as const) {
      const health = new MemoryHealthStore();
      const { attempt, tried } = scripted(failing);
      const run = runRoute(
        plan(routes, health),
        ask,
        { ...(maxAttempts === undefined ? {} : { maxAttempts }) },
        {
          attempt,
          health,
          now: () => NOW,
        },
      );
      await expect(run).rejects.toThrow(`${expected} ${expected === 1 ? 'attempt' : 'attempts'} failed`);
      expect(tried).toHaveLength(expected);
    }
  });

  it('stops without blaming the route when the client goes away', async () => {
    const health = new MemoryHealthStore();
    const controller = new AbortController();
    const attempt = async (): Promise<AttemptResult<string>> => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    };
    const run = runRoute(
      plan([route('a'), route('b')], health),
      ask,
      {},
      {
        attempt,
        health,
        now: () => NOW,
        signal: controller.signal,
      },
    );
    await expect(run).rejects.toThrow('aborted');
    expect(health.availableAt(route('a'), NOW)).toBe(0);
    expect(health.outcomes(route('a'), NOW).failures).toBe(0);
  });

  it('treats unrecognised errors as unknown failures and keeps going', async () => {
    const health = new MemoryHealthStore();
    const attempt = async (r: Route): Promise<AttemptResult<string>> => {
      if (r.model === 'a') throw new TypeError(`boom with key gsk_${'x'.repeat(30)}`);
      return { value: 'ok' };
    };
    const out = await runRoute(
      plan([route('a'), route('b')], health),
      ask,
      {},
      { attempt, health, now: () => NOW },
    );
    expect(out.attempts[0]).toMatchObject({ kind: 'unknown', message: 'boom with key gsk_[redacted]' });
  });
});
