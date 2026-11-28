// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { OUTCOME_HALF_LIFE_MS } from '../src/health.js';
import { contextNeeded, MemoryHealthStore, parseTokenCount } from '../src/index.js';

const T0 = Date.parse('2026-11-29T10:00:00Z');
const A = { keyId: 'k1', model: 'org/model-a' };
const B = { keyId: 'k1', model: 'model-b' };
const C = { keyId: 'k2', model: 'org/model-a' };

describe('context arithmetic', () => {
  it('adds a 20% margin to estimated input, plus the output budget, never below the floor', () => {
    expect(contextNeeded(10_000, 1_000)).toBe(13_000);
    expect(contextNeeded(100, 100, 32_000)).toBe(32_000);
  });

  it.each([
    [8192, 8192],
    ['32k', 32_000],
    ['128K', 128_000],
    ['1m', 1_000_000],
    ['1.5M', 1_500_000],
    ['200_000', 200_000],
    ['200,000', 200_000],
  ] as const)('parses %s', (input, tokens) => expect(parseTokenCount(input)).toBe(tokens));

  it('rejects what is not a token count', () => {
    for (const bad of ['', 'lots', '12g', '-5', Number.NaN, -1]) expect(parseTokenCount(bad)).toBeUndefined();
  });
});

describe('MemoryHealthStore', () => {
  it('fades outcomes with the half-life', () => {
    const h = new MemoryHealthStore();
    h.recordSuccess(A, {}, T0);
    h.recordSuccess(A, {}, T0);
    h.recordFailure(A, 'server', T0);
    expect(h.outcomes(A, T0)).toEqual({ successes: 2, failures: 1 });
    const later = h.outcomes(A, T0 + OUTCOME_HALF_LIFE_MS);
    expect(later.successes).toBeCloseTo(1);
    expect(later.failures).toBeCloseTo(0.5);
    expect(h.outcomes(B, T0)).toEqual({ successes: 0, failures: 0 });
  });

  it('smooths latency samples and ignores missing or invalid ones', () => {
    const h = new MemoryHealthStore();
    h.recordSuccess(A, { ttftMs: 1000, tokensPerSecond: 50 }, T0);
    h.recordSuccess(A, { ttftMs: 2000, tokensPerSecond: Number.NaN }, T0);
    expect(h.latency(A)).toEqual({ ttftMs: 1300, tokensPerSecond: 50 });
    expect(h.latency(B)).toEqual({});
  });

  it('counts requests and tokens per minute and per UTC day', () => {
    const h = new MemoryHealthStore();
    h.recordRequest(A, 100, T0);
    h.recordRequest(A, 50, T0 + 30_000);
    h.recordSuccess(A, { outputTokens: 10 }, T0 + 31_000);
    expect(h.usage(A, T0 + 59_000)).toEqual({
      minute: { requests: 2, tokens: 160 },
      day: { requests: 2, tokens: 160 },
    });
    expect(h.usage(A, T0 + 60_000).minute).toEqual({ requests: 0, tokens: 0 });
    expect(h.usage(A, T0 + 60_000).day.requests).toBe(2);
    expect(h.usage(A, Date.parse('2026-11-30T00:00:00Z')).day).toEqual({ requests: 0, tokens: 0 });
  });

  it('parks a route for as long as the provider asked, or the policy default', () => {
    const h = new MemoryHealthStore();
    h.recordFailure(A, 'rate_limited', T0, 30_000);
    expect(h.availableAt(A, T0)).toBe(T0 + 30_000);
    expect(h.availableAt(A, T0 + 30_000)).toBe(0);
    h.recordFailure(B, 'server', T0);
    expect(h.availableAt(B, T0)).toBe(T0 + 15_000);
    h.recordFailure(B, 'rate_limited', T0, 10 * 24 * 3_600_000);
    expect(h.availableAt(B, T0)).toBe(T0 + 24 * 3_600_000);
  });

  it('parks every route on a key after an auth failure, and none after request-level failures', () => {
    const h = new MemoryHealthStore();
    h.recordFailure(A, 'auth', T0);
    expect(h.availableAt(B, T0)).toBe(T0 + 3_600_000);
    expect(h.availableAt(C, T0)).toBe(0);
    for (const kind of ['context_overflow', 'invalid_request', 'content_filtered'] as const) {
      h.recordFailure(C, kind, T0);
    }
    expect(h.availableAt(C, T0)).toBe(0);
    expect(h.outcomes(C, T0)).toEqual({ successes: 0, failures: 0 });
  });

  it('only errors count against reliability; capacity and key problems do not', () => {
    const h = new MemoryHealthStore();
    for (const kind of ['auth', 'rate_limited', 'quota_exhausted', 'model_unavailable'] as const) {
      h.recordFailure(A, kind, T0);
    }
    expect(h.outcomes(A, T0).failures).toBe(0);
    for (const kind of ['overloaded', 'server', 'timeout', 'network', 'unknown'] as const)
      h.recordFailure(B, kind, T0);
    expect(h.outcomes(B, T0).failures).toBe(5);
  });

  it('survives a JSON snapshot round trip, dropping cooldowns that ended', () => {
    const h = new MemoryHealthStore();
    h.recordRequest(A, 100, T0);
    h.recordSuccess(A, { ttftMs: 400 }, T0);
    h.recordFailure(B, 'rate_limited', T0, 5_000);
    h.recordFailure(C, 'auth', T0);
    const saved = JSON.parse(JSON.stringify(h.snapshot(T0)));
    const restored = new MemoryHealthStore();
    restored.restore(saved, T0 + 10_000);
    expect(restored.outcomes(A, T0)).toEqual(h.outcomes(A, T0));
    expect(restored.latency(A)).toEqual({ ttftMs: 400 });
    expect(restored.usage(A, T0).day.requests).toBe(1);
    expect(restored.availableAt(B, T0 + 10_000)).toBe(0);
    expect(restored.availableAt(C, T0 + 10_000)).toBe(T0 + 3_600_000);
    expect(() => restored.restore({ ...saved, version: 2 }, T0)).toThrow(/version/);
  });
});
