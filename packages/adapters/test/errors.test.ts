// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  classifyFailure,
  ProviderError,
  parseDuration,
  providerErrorFromResponse,
  retryAfterFrom,
} from '../src/index.js';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const headers = (h: Record<string, string>) => new Headers(h);

describe('parseDuration', () => {
  it.each([
    ['12s', 12_000],
    ['250ms', 250],
    ['1m26s', 86_000],
    ['2m0.5s', 120_500],
    ['1h2m3s', 3_723_000],
    ['1.5 seconds', 1_500],
    ['2 minutes, 30 seconds', 150_000],
    ['1 hour and 5 minutes', 3_900_000],
    ['30', 30_000],
  ])('%s', (text, ms) => expect(parseDuration(text)).toBe(ms));

  it('rejects text that is not only a duration', () => {
    for (const text of ['', 'soon', '5 parsecs', '12s later', '-3s'])
      expect(parseDuration(text)).toBeUndefined();
  });
});

describe('retryAfterFrom', () => {
  it('reads Retry-After as seconds or as an HTTP date, and retry-after-ms', () => {
    expect(retryAfterFrom(headers({ 'retry-after': '20' }), undefined, '', NOW)).toBe(20_000);
    expect(
      retryAfterFrom(headers({ 'retry-after': 'Sun, 29 Nov 2026 12:01:30 GMT' }), undefined, '', NOW),
    ).toBe(90_000);
    expect(
      retryAfterFrom(headers({ 'retry-after-ms': '1500', 'retry-after': '9' }), undefined, '', NOW),
    ).toBe(1_500);
  });

  it('waits for the exhausted window when only per-window reset headers are given', () => {
    const h = headers({
      'x-ratelimit-remaining-requests': '0',
      'x-ratelimit-reset-requests': '6s',
      'x-ratelimit-remaining-tokens': '9000',
      'x-ratelimit-reset-tokens': '3m',
      'anthropic-ratelimit-output-tokens-remaining': '0',
      'anthropic-ratelimit-output-tokens-reset': '2026-11-29T12:00:45Z',
    });
    expect(retryAfterFrom(h, undefined, '', NOW)).toBe(45_000);
  });

  it('reads Google-style retryDelay and numeric retry_after fields from the body', () => {
    const google = { error: { code: 429, details: [{ '@type': 'RetryInfo', retryDelay: '37s' }] } };
    expect(retryAfterFrom(headers({}), google, '', NOW)).toBe(37_000);
    expect(retryAfterFrom(headers({}), { error: { retry_after: 4 } }, '', NOW)).toBe(4_000);
  });

  it('reads waits stated in prose', () => {
    for (const [text, ms] of [
      ['Rate limit reached. Please try again in 1m26s.', 86_000],
      ['Too many requests, retry after 30 seconds', 30_000],
      ['quota resets in 2 hours', 7_200_000],
    ] as const) {
      expect(retryAfterFrom(headers({}), undefined, text, NOW)).toBe(ms);
    }
    expect(retryAfterFrom(headers({}), undefined, 'try again later', NOW)).toBeUndefined();
  });

  it('prefers headers, clamps the past to 0 and caps waits at a day', () => {
    expect(retryAfterFrom(headers({ 'retry-after': '5' }), undefined, 'try again in 50s', NOW)).toBe(5_000);
    expect(
      retryAfterFrom(headers({ 'retry-after': 'Sat, 28 Nov 2026 00:00:00 GMT' }), undefined, '', NOW),
    ).toBe(0);
    expect(retryAfterFrom(headers({ 'retry-after': '999999' }), undefined, '', NOW)).toBe(86_400_000);
  });

  it('stays bounded on hostile bodies', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(retryAfterFrom(headers({}), cyclic, '', NOW)).toBeUndefined();
    let deep: Record<string, unknown> = { retryDelay: '5s' };
    for (let i = 0; i < 1000; i++) deep = { inner: deep };
    expect(retryAfterFrom(headers({}), deep, '', NOW)).toBeUndefined();
  });
});

describe('classifyFailure', () => {
  it.each([
    [401, 'invalid api key', 'auth'],
    [403, 'forbidden', 'auth'],
    [404, 'model not found', 'model_unavailable'],
    [400, 'The model `x` has been decommissioned', 'model_unavailable'],
    [408, '', 'timeout'],
    [504, 'gateway timeout', 'timeout'],
    [413, 'payload too large', 'context_overflow'],
    [400, "This model's maximum context length is 8192 tokens", 'context_overflow'],
    [400, 'prompt is too long: 210000 tokens > 200000 maximum', 'context_overflow'],
    [400, 'Output blocked by content filtering policy', 'content_filtered'],
    [400, 'messages: field required', 'invalid_request'],
    [422, 'unprocessable', 'invalid_request'],
    [402, 'insufficient credits', 'quota_exhausted'],
    [429, 'You exceeded your current quota', 'quota_exhausted'],
    [429, 'Requests per day limit reached', 'quota_exhausted'],
    [429, 'Rate limit reached for requests per minute', 'rate_limited'],
    [529, 'Overloaded', 'overloaded'],
    [503, 'service unavailable', 'overloaded'],
    [500, 'model is at capacity', 'overloaded'],
    [500, 'internal error', 'server'],
    [418, "I'm a teapot", 'unknown'],
  ] as const)('%i %s → %s', (status, message, kind) => {
    expect(classifyFailure(status, message)).toBe(kind);
  });
});

describe('providerErrorFromResponse', () => {
  it('builds a redacted, classified error with the wait the provider asked for', async () => {
    const res = new Response(
      JSON.stringify({
        error: { message: 'Limit hit for key gsk_ABCDEFGHIJKLMNOPQRSTUV. Try again in 12s.' },
      }),
      { status: 429, headers: { 'content-type': 'application/json' } },
    );
    const err = await providerErrorFromResponse(res, NOW);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({
      kind: 'rate_limited',
      status: 429,
      retryAfterMs: 12_000,
      retryElsewhere: true,
    });
    expect(err.message).toBe('429: Limit hit for key gsk_[redacted]. Try again in 12s.');
  });

  it('handles plain-text and empty bodies', async () => {
    const text = await providerErrorFromResponse(new Response('upstream exploded', { status: 502 }), NOW);
    expect(text).toMatchObject({ kind: 'server', message: '502: upstream exploded' });
    const empty = await providerErrorFromResponse(new Response(null, { status: 400 }), NOW);
    expect(empty).toMatchObject({ kind: 'invalid_request', retryElsewhere: false });
    expect(empty.message).toMatch(/^400: /);
  });
});
