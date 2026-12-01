// SPDX-License-Identifier: Apache-2.0
// Daily usage totals (P5-05; ADR-043), on workerd (D1) and Node (SQLite) alike.
import { serverSchema as s } from '@codefree/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { runHousekeeping } from '../src/housekeeping.js';
import { type Harness, req, seedSession, seedUser } from './api.suite.js';

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function usageSuite(runtime: string, h: () => Harness) {
  const upload = (token: string, body: unknown) =>
    h().fetch(
      req('/api/v1/usage', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      }),
    );
  const read = async (token: string, days = 30) => {
    const res = await h().fetch(
      req(`/api/v1/usage?days=${days}`, { headers: { authorization: `Bearer ${token}` } }),
    );
    expect(res.status).toBe(200);
    return (await res.json()) as {
      days: Array<{ day: string; input_tokens: number; output_tokens: number; requests: number }>;
      by_model: Array<{ provider: string; model: string; input_tokens: number; requests: number }>;
      by_tool: Array<{ tool: string; requests: number; failures: number }>;
      balances: Array<{ provider: string; remaining: number; unit: string }>;
    };
  };
  const today = isoDay(Date.now());
  const yesterday = isoDay(Date.now() - DAY);
  const llama = (input: number, requests = 1) => ({
    provider: 'groq',
    model: 'llama-3.3-70b',
    input_tokens: input,
    output_tokens: input / 10,
    requests,
  });

  describe(`usage API on ${runtime}`, () => {
    it('adds up devices and days, and a repeat upload replaces, never doubles', async () => {
      const db = h().db();
      await seedUser(db, 'g1', 'usage@example.com');
      await seedSession(db, 'g1', 'cli', 'tok-g1-cli');
      await seedSession(db, 'g1', 'cli', 'tok-g1-laptop');
      await seedSession(db, 'g1', 'web', 'tok-g1-web');
      const first = await upload('tok-g1-cli', {
        days: [
          { day: yesterday, usage: [llama(1000, 2)] },
          { day: today, usage: [llama(500), { ...llama(100), model: 'qwen-coder' }] },
        ],
        balances: [{ provider: 'openrouter', remaining: 4.5, unit: 'usd', checked: `${today}T08:00:00Z` }],
      });
      expect(first.status).toBe(200);
      // The same device uploads today again later: today's part is replaced.
      expect((await upload('tok-g1-cli', { days: [{ day: today, usage: [llama(800, 3)] }] })).status).toBe(
        200,
      );
      // Another device adds its own.
      expect((await upload('tok-g1-laptop', { days: [{ day: today, usage: [llama(200)] }] })).status).toBe(
        200,
      );

      const usage = await read('tok-g1-web');
      expect(usage.days).toEqual([
        { day: yesterday, input_tokens: 1000, output_tokens: 100, requests: 2, failures: 0 },
        { day: today, input_tokens: 1000, output_tokens: 100, requests: 4, failures: 0 },
      ]);
      expect(usage.by_model).toEqual([
        {
          provider: 'groq',
          model: 'llama-3.3-70b',
          input_tokens: 2000,
          output_tokens: 200,
          requests: 6,
          failures: 0,
        },
      ]);
      expect(usage.balances).toEqual([
        { provider: 'openrouter', remaining: 4.5, unit: 'usd', checked: `${today}T08:00:00Z` },
      ]);
    });

    it('adds failures, average latency and time to first token per model, and requests per tool (ADR-051)', async () => {
      const db = h().db();
      await seedUser(db, 'g5', 'usage5@example.com');
      await seedSession(db, 'g5', 'cli', 'tok-g5-cli');
      await seedSession(db, 'g5', 'cli', 'tok-g5-laptop');
      await seedSession(db, 'g5', 'web', 'tok-g5-web');
      const model = (requests: number, latency: number, ttft: number) => ({
        provider: 'groq',
        model: 'qwen',
        input_tokens: 10,
        output_tokens: 1,
        requests,
        failures: 1,
        latency_ms: latency,
        ttft_ms: ttft,
      });
      const tools = [{ tool: 'claude-code', requests: 3, failures: 1 }];
      expect(
        (await upload('tok-g5-cli', { days: [{ day: today, usage: [model(3, 1000, 200)], tools }] })).status,
      ).toBe(200);
      expect(
        (await upload('tok-g5-laptop', { days: [{ day: today, usage: [model(1, 2000, 600)], tools }] }))
          .status,
      ).toBe(200);
      const usage = await read('tok-g5-web');
      expect(usage.by_model).toEqual([
        {
          provider: 'groq',
          model: 'qwen',
          input_tokens: 20,
          output_tokens: 2,
          requests: 4,
          failures: 2,
          latency_ms: 1250, // weighted by requests: (3 × 1000 + 1 × 2000) / 4
          ttft_ms: 300,
        },
      ]);
      expect(usage.by_tool).toEqual([{ tool: 'claude-code', requests: 6, failures: 2 }]);
      expect(usage.days).toEqual([
        { day: today, input_tokens: 20, output_tokens: 2, requests: 4, failures: 2 },
      ]);
    });

    it('keeps a heavy month under the cap: 10 models and 5 tools a day on two devices', async () => {
      const db = h().db();
      await seedUser(db, 'g6', 'usage6@example.com');
      await seedSession(db, 'g6', 'cli', 'tok-g6-a');
      await seedSession(db, 'g6', 'cli', 'tok-g6-b');
      const start = Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`);
      const days = Array.from({ length: 30 }, (_, i) => isoDay(start + i * DAY)).filter((d) => d <= today);
      const heavy = days.map((day) => ({
        day,
        usage: Array.from({ length: 10 }, (_, m) => ({
          provider: 'openrouter',
          model: `vendor/a-long-model-name-${m}:free`,
          input_tokens: 123_456_789,
          output_tokens: 12_345_678,
          requests: 9999,
          failures: 999,
          latency_ms: 12_345,
          ttft_ms: 1234,
        })),
        tools: Array.from({ length: 5 }, (_, t) => ({
          tool: `tool-number-${t}`,
          requests: 9999,
          failures: 999,
        })),
      }));
      for (const token of ['tok-g6-a', 'tok-g6-b'])
        expect((await upload(token, { days: heavy })).status).toBe(200);
    });

    it('takes uploads only from apps, within the last 90 days', async () => {
      const db = h().db();
      await seedUser(db, 'g2', 'usage2@example.com');
      await seedSession(db, 'g2', 'web', 'tok-g2-web');
      await seedSession(db, 'g2', 'cli', 'tok-g2-cli');
      expect((await upload('tok-g2-web', { days: [{ day: today, usage: [llama(1)] }] })).status).toBe(403);
      const old = isoDay(Date.now() - 120 * DAY);
      expect((await upload('tok-g2-cli', { days: [{ day: old, usage: [llama(1)] }] })).status).toBe(400);
      expect(
        (await upload('tok-g2-cli', { days: [{ day: today, usage: [{ ...llama(1), requests: -1 }] }] }))
          .status,
      ).toBe(400);
      expect((await read('tok-g2-cli')).days).toEqual([]);
    });

    it('keeps about 90 days: housekeeping drops older months', async () => {
      const db = h().db();
      await seedUser(db, 'g3', 'usage3@example.com');
      const now = Date.now();
      const months = [isoDay(now - 200 * DAY), isoDay(now - 130 * DAY), isoDay(now)].map((d) =>
        d.slice(0, 7),
      );
      for (const month of months)
        await db
          .insert(s.usageMonth)
          .values({ userId: 'g3', month, data: '{"days":{}}', version: 1, updatedAt: now });
      await runHousekeeping(db, now);
      const kept = await db
        .select({ month: s.usageMonth.month })
        .from(s.usageMonth)
        .where(eq(s.usageMonth.userId, 'g3'));
      expect(kept.map((r) => r.month)).toEqual([months[2]]);
    });
  });
}
