// SPDX-License-Identifier: Apache-2.0
// What each settings call costs in D1 (P5-04; ADR-044's budget: 60 rows read and 5 written a user a day), measured
// from D1's result meta on workerd. A change here is a change to doc/09's budget table.
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { serverSchema } from '@codefree/db';
import { emptySettings } from '@codefree/sync';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/entry.worker.js';
import { ORIGIN, seedSession, seedUser } from './api.suite.js';
import { meter, meteredEnv } from './meter.js';
import { GROQ_KEY } from './settings.suite.js';

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

/** One call as a device would make it, and the D1 rows it read and wrote. */
async function cost(token: string, path: string, init: RequestInit = {}) {
  const m = meter();
  const request = new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: {
      origin: ORIGIN,
      authorization: `Bearer ${token}`,
      ...(init.headers as Record<string, string>),
    },
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, meteredEnv(m), ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, read: m.rowsRead, written: m.rowsWritten };
}

describe('settings calls in D1 rows', () => {
  it('stay small: a read is a few rows, a write two', async () => {
    const db = drizzle(env.DB, { schema: serverSchema });
    await seedUser(db, 'r1', 'rows@example.com');
    await seedSession(db, 'r1', 'cli', 'tok-r1');
    const json = { 'content-type': 'application/json' };
    const calls = {
      firstRead: await cost('tok-r1', '/api/v1/settings'),
      firstWrite: await cost('tok-r1', '/api/v1/settings', {
        method: 'PUT',
        headers: { ...json, 'if-match': '"0"' },
        body: JSON.stringify({ settings: emptySettings() }),
      }),
      addKey: await cost('tok-r1', '/api/v1/keys/c-groq', {
        method: 'PUT',
        headers: json,
        body: JSON.stringify({ key: GROQ_KEY }),
      }),
      readWithKeys: await cost('tok-r1', '/api/v1/settings?keys=1'),
      unchanged: await cost('tok-r1', '/api/v1/settings?keys=1', { headers: { 'if-none-match': '"2-k"' } }),
      write: await cost('tok-r1', '/api/v1/settings', {
        method: 'PUT',
        headers: { ...json, 'if-match': '"2"' },
        body: JSON.stringify({ settings: emptySettings() }),
      }),
    };
    expect(Object.values(calls).map((c) => c.status)).toEqual([200, 200, 200, 200, 304, 200]);
    // Each call also reads the session (Better Auth) and its device: about 3 rows.
    expect(calls.firstRead.read).toBeLessThanOrEqual(6);
    expect(calls.readWithKeys.read).toBeLessThanOrEqual(8);
    expect(calls.unchanged.read).toBeLessThanOrEqual(6);
    // The day's first call writes the device's last-seen time (at most once a day); later reads write nothing.
    expect(calls.firstRead.written).toBeLessThanOrEqual(1);
    for (const name of ['readWithKeys', 'unchanged'] as const) expect(calls[name].written, name).toBe(0);
    // A write is the document's row and its primary-key index.
    expect(calls.write.written).toBeLessThanOrEqual(2);
    expect(calls.firstWrite.written).toBeLessThanOrEqual(2);
    // A key is its row and index, and the version bump.
    expect(calls.addKey.written).toBeLessThanOrEqual(4);
  });

  it('usage: an upload writes one month row, a 30-day read is a few rows (P5-05)', async () => {
    const db = drizzle(env.DB, { schema: serverSchema });
    await seedUser(db, 'r2', 'usage-rows@example.com');
    await seedSession(db, 'r2', 'cli', 'tok-r2');
    await cost('tok-r2', '/api/v1/settings'); // the day's last-seen write, out of the way
    const today = new Date().toISOString().slice(0, 10);
    const usage = [{ provider: 'groq', model: 'llama', input_tokens: 10, output_tokens: 1, requests: 1 }];
    const upload = await cost('tok-r2', '/api/v1/usage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ days: [{ day: today, usage }] }),
    });
    const again = await cost('tok-r2', '/api/v1/usage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ days: [{ day: today, usage }] }),
    });
    const read = await cost('tok-r2', '/api/v1/usage?days=30');
    expect([upload.status, again.status, read.status]).toEqual([200, 200, 200]);
    // A month row and its index; an update rewrites the row only.
    expect(upload.written).toBeLessThanOrEqual(2);
    expect(again.written).toBeLessThanOrEqual(2);
    expect(read.read).toBeLessThanOrEqual(8);
    expect(read.written).toBe(0);
  });
});
