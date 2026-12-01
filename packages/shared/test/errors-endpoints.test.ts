// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  CodefreeError,
  DEFAULT_ENDPOINTS,
  ERROR_STATUS,
  isBelowMinClient,
  isErrorCode,
  parseEndpoints,
  secondsUntilUtcMidnight,
  toErrorBody,
} from '../src/index.js';

describe('errors', () => {
  it('maps every code to the HTTP status in doc/08', () => {
    expect(ERROR_STATUS).toEqual({
      unauthorized: 401,
      forbidden: 403,
      not_found: 404,
      invalid_request: 400,
      stale_vault: 409,
      version_conflict: 412,
      item_too_large: 413,
      quota_exceeded: 413,
      rate_limited: 429,
      daily_quota: 429,
      internal: 500,
      unavailable: 503,
    });
  });

  it('serialises a CodefreeError with retry_after', () => {
    const err = new CodefreeError('daily_quota', 'Sync is paused until 00:00 UTC.', { retryAfter: 60 });
    expect(err.status).toBe(429);
    expect(toErrorBody(err)).toEqual({
      status: 429,
      body: { error: { code: 'daily_quota', message: 'Sync is paused until 00:00 UTC.', retry_after: 60 } },
    });
  });

  it('hides unknown errors behind `internal`', () => {
    const { status, body } = toErrorBody(new Error('db password=hunter2 at /srv/x'));
    expect(status).toBe(500);
    expect(body.error.message).toBe('Internal error');
  });

  it('recognises error codes', () => {
    expect(isErrorCode('stale_vault')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
  });

  it('counts seconds to the UTC daily reset', () => {
    expect(secondsUntilUtcMidnight(new Date('2026-11-28T23:59:30Z'))).toBe(30);
    expect(secondsUntilUtcMidnight(new Date('2026-11-28T00:00:00Z'))).toBe(86_400);
  });
});

describe('endpoints discovery', () => {
  it('accepts the documented shape', () => {
    expect(parseEndpoints(DEFAULT_ENDPOINTS)).toEqual(DEFAULT_ENDPOINTS);
  });

  it('rejects http URLs, bad versions and unknown schema versions', () => {
    expect(parseEndpoints({ ...DEFAULT_ENDPOINTS, api: 'http://insecure.example' })).toBeNull();
    expect(parseEndpoints({ ...DEFAULT_ENDPOINTS, min_client: 'latest' })).toBeNull();
    expect(parseEndpoints({ ...DEFAULT_ENDPOINTS, version: 2 })).toBeNull();
    expect(parseEndpoints('not json')).toBeNull();
  });

  it('compares client versions', () => {
    expect(isBelowMinClient('0.1.0', '0.2.0')).toBe(true);
    expect(isBelowMinClient('1.10.0', '1.9.9')).toBe(false);
    expect(isBelowMinClient('1.2.3', '1.2.3')).toBe(false);
    expect(isBelowMinClient('1.2.3-beta.1', '1.2.3')).toBe(false);
  });
});
