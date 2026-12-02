// SPDX-License-Identifier: Apache-2.0
// This device's analytics and request log (ADR-051): `codefree stats` with p50 and p95 by provider, model or tool,
// `codefree logs` with filters, prompts kept only when turned on (and removed when turned off), and 90 days kept.
import { clientSchema } from '@codefree/db/client';
import { afterAll, describe, expect, it } from 'vitest';
import { pruneLog } from '../src/analytics.js';
import { ExitCode } from '../src/index.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function seeded() {
  const d = world.device({ interactive: false });
  const now = d.services.clock.now();
  const row = (at: number, extra: Partial<typeof clientSchema.usageLog.$inferInsert>) => ({
    at,
    tool: 'editor',
    provider: 'groq',
    model: 'llama',
    inputTokens: 10,
    outputTokens: 5,
    latencyMs: 100,
    status: 200,
    ...extra,
  });
  await d.db.insert(clientSchema.usageLog).values([
    // The last 24 hours: groq answers four times; cerebras is busy once, then groq answers.
    row(now - HOUR, { latencyMs: 100, ttftMs: 40 }),
    row(now - 2 * HOUR, { latencyMs: 200, ttftMs: 60 }),
    row(now - 3 * HOUR, { latencyMs: 300, tool: 'apps' }),
    row(now - 4 * HOUR, {
      provider: 'cerebras',
      model: 'qwen',
      errorKind: 'rate_limited',
      error: 'Slow down',
      status: null,
      inputTokens: null,
      outputTokens: null,
      latencyMs: 50,
    }),
    row(now - 4 * HOUR + 1, { latencyMs: 1000, route: 'groq/llama; fallbacks=cerebras/qwen', prompt: 'hi' }),
    // Ten days ago, and 100 days ago.
    row(now - 10 * DAY, {}),
    row(now - 100 * DAY, {}),
  ]);
  return d;
}

describe('codefree stats', () => {
  it('counts calls, success, tokens, latency and first token p50 and p95, by model, provider or tool', async () => {
    const d = await seeded();
    expect(await d.run('stats', '--json')).toBe(ExitCode.ok);
    const day = d.io.json<{
      totals: Record<string, number>;
      by_model: Array<{ key: string; requests: number }>;
      by_tool: Array<{ key: string; requests: number }>;
      series: Array<{ requests: number }>;
    }>();
    expect(day.totals).toEqual({
      requests: 5,
      failures: 1,
      success_rate: 0.8,
      input_tokens: 40,
      output_tokens: 20,
      latency_p50: 200,
      latency_p95: 1000,
      ttft_p50: 40,
      ttft_p95: 60,
    });
    expect(day.by_model.map((g) => [g.key, g.requests])).toEqual([
      ['groq/llama', 4],
      ['cerebras/qwen', 1],
    ]);
    expect(day.by_tool.map((g) => [g.key, g.requests])).toEqual([
      ['editor', 4],
      ['apps', 1],
    ]);
    expect(day.series).toHaveLength(24);
    expect(day.series.reduce((n, s) => n + s.requests, 0)).toBe(5);
    expect(await d.run('stats', '--range', '30d', '--json')).toBe(ExitCode.ok);
    expect(d.io.json<{ totals: { requests: number }; series: unknown[] }>()).toMatchObject({
      totals: { requests: 6 },
      series: { length: 30 },
    });
    expect(await d.run('stats', '--by', 'provider')).toBe(ExitCode.ok);
    expect(d.io.stdout.at(-1)).toContain('5 calls, 80% succeeded, 40 tokens in and 20 out.');
    expect(d.io.stdout.at(-1)).toContain('cerebras: 1 calls, 0%');
    expect(await d.run('stats', '--range', '1y')).toBe(ExitCode.usage);
  });
});

describe('codefree logs', () => {
  it('lists the newest first, with filters, and keeps prompts only when turned on', async () => {
    const d = await seeded();
    expect(await d.run('logs', '--range', '24h', '--json')).toBe(ExitCode.ok);
    const rows = d.io.json<Array<{ provider: string; route: string | null; status: number | null }>>();
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ provider: 'groq', status: 200 });
    expect(await d.run('logs', '--range', '24h', '--errors', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual([
      expect.objectContaining({
        provider: 'cerebras',
        error_kind: 'rate_limited',
        error: 'Slow down',
        status: null,
      }),
    ]);
    expect(await d.run('logs', '--tool', 'apps', '--json')).toBe(ExitCode.ok);
    expect(d.io.json<unknown[]>()).toHaveLength(1);
    expect(await d.run('logs', '--provider', 'groq', '--limit', '2', '--json')).toBe(ExitCode.ok);
    expect(d.io.json<unknown[]>()).toHaveLength(2);
    expect(await d.run('logs', '--range', '24h', '--errors')).toBe(ExitCode.ok);
    expect(d.io.stdout.at(-1)).toContain('cerebras/qwen  rate_limited: Slow down');

    // Turning prompts off removes the ones kept; on keeps them from then on.
    expect(await d.run('logs', 'prompts', 'on')).toBe(ExitCode.ok);
    expect(await d.run('logs', 'prompts', 'off', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual({ prompts: false });
    expect(await d.run('logs', '--range', '24h', '--json')).toBe(ExitCode.ok);
    expect(d.io.json<Array<{ prompt: string | null }>>().every((r) => r.prompt === null)).toBe(true);
    expect(await d.run('logs', 'prompts', 'maybe')).toBe(ExitCode.usage);
  });

  it('gets what the gateway saw: the model asked for, the route, the status, and the prompt once kept', async () => {
    const d = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
    expect(await d.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    expect(await d.run('models', 'use', 'qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'first', '--json')).toBe(ExitCode.ok);
    expect(await d.run('logs', 'prompts', 'on')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'second', '--json')).toBe(ExitCode.ok);
    expect(await d.run('logs', '--json')).toBe(ExitCode.ok);
    const rows = d.io.json<Array<Record<string, unknown>>>();
    expect(rows).toEqual([
      expect.objectContaining({
        requested: expect.stringMatching(/^codefree\//),
        provider: 'groq',
        status: 200,
        route: 'groq/qwen-coder',
        prompt: 'second',
      }),
      expect.objectContaining({ status: 200, prompt: null }),
    ]);
  });

  it('keeps 90 days', async () => {
    const d = await seeded();
    await pruneLog(d.services);
    expect(await d.run('logs', '--range', '90d', '--json')).toBe(ExitCode.ok);
    expect(d.io.json<unknown[]>()).toHaveLength(6);
    expect(await d.db.select().from(clientSchema.usageLog)).toHaveLength(6);
  });
});
