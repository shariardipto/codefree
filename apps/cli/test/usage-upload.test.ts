// SPDX-License-Identifier: Apache-2.0
// Usage for the dashboard (P5-07; ADR-043): a signed-in device uploads its daily totals once a day, catches up what it
// used before, never counts a day twice, sends nothing when it has nothing, and reports what providers say is left.
import { clientSchema } from '@codefree/db/client';
import { afterAll, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/index.js';
import { API, createWorld, GROQ_KEY, signedCatalog } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

const DAY = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The dashboard's view of the account (the website's call). */
async function dashboard(webToken: string) {
  const res = await world.fetch(`${API}/api/v1/usage?days=30`, {
    headers: { authorization: `Bearer ${webToken}` },
  });
  return (await res.json()) as {
    days: Array<{ day: string; input_tokens: number; output_tokens: number; requests: number }>;
    balances: Array<{ provider: string; remaining: number; unit: string }>;
  };
}

/** A device whose usage uploads are counted. */
function device(webToken: string, stdin = '') {
  const d = world.device({ webToken, interactive: false, stdin });
  const uploads: unknown[] = [];
  const fetchFn = d.services.fetch;
  d.services.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url === `${API}/api/v1/usage` && request.method === 'POST')
      uploads.push(await request.clone().json());
    if (request.url === 'https://openrouter.ai/api/v1/credits')
      return Response.json({ data: { total_credits: 10, total_usage: 3.456 } });
    return fetchFn(request);
  }) as typeof fetch;
  return { d, uploads };
}

describe('usage uploads', () => {
  it('once a day, with what came before, never counting a day twice', async () => {
    const webToken = await world.seedAccount('u-usage', 'usage@example.com');
    const { d, uploads } = device(webToken, `${GROQ_KEY}\n`);
    const start = d.services.clock.now();
    // Used two days ago, before signing in (local mode).
    await d.db.insert(clientSchema.usageLog).values({
      at: start - 2 * DAY,
      provider: 'groq',
      model: 'qwen-coder',
      inputTokens: 100,
      outputTokens: 10,
      latencyMs: 5,
    });
    expect(await d.run('login', '--json')).toBe(ExitCode.ok);
    expect(await d.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    expect(uploads).toHaveLength(1);
    expect((await dashboard(webToken)).days).toEqual([
      { day: isoDay(start - 2 * DAY), input_tokens: 100, output_tokens: 10, requests: 1, failures: 0 },
    ]);

    // Two chats today; later commands today upload nothing more.
    expect(await d.run('models', 'use', 'qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'one', '--json')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'two', '--json')).toBe(ExitCode.ok);
    expect(await d.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(uploads).toHaveLength(1);

    // The next day: today's chats go up, the older day isn't sent again.
    await d.services.clock.sleep(DAY);
    expect(await d.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(uploads).toHaveLength(2);
    expect((uploads[1] as { days: Array<{ day: string }> }).days.map((x) => x.day)).toEqual([isoDay(start)]);
    expect((await dashboard(webToken)).days).toEqual([
      { day: isoDay(start - 2 * DAY), input_tokens: 100, output_tokens: 10, requests: 1, failures: 0 },
      { day: isoDay(start), input_tokens: 8, output_tokens: 6, requests: 2, failures: 0 },
    ]);

    // A day with nothing used sends nothing.
    await d.services.clock.sleep(DAY);
    expect(await d.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(uploads).toHaveLength(2);
  });

  it('reports what providers say is left: a balance, or today’s free tier', async () => {
    Object.assign(
      world.catalog,
      await signedCatalog(131_072, undefined, {
        free_tier: { rpd: 1000, tpd: 500_000, verified: '2026-11-01' },
      }),
    );
    const webToken = await world.seedAccount('u-left', 'left@example.com');
    const { d, uploads } = device(webToken, `${GROQ_KEY}\n`);
    expect(await d.run('login', '--json')).toBe(ExitCode.ok);
    expect(await d.run('catalog', '--refresh', '--json')).toBe(ExitCode.ok);
    expect(await d.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    d.io.stdin = 'sk-or-test-key\n';
    expect(
      await d.run(
        'providers',
        'add',
        'openrouter',
        '--key-stdin',
        '--no-test',
        '--model',
        'openai/gpt-4o-mini',
        '--json',
      ),
    ).toBe(ExitCode.ok);
    expect(await d.run('chat', 'hi', '--model', 'groq/qwen-coder', '--json')).toBe(ExitCode.ok);

    expect(await d.run('usage', '--json')).toBe(ExitCode.ok);
    expect(d.io.json<{ remaining: unknown[] }>().remaining).toEqual([
      { provider: 'groq', free_tier: { requests_left: 999, tokens_left: 500_000 - 7 } },
      { provider: 'openrouter', balance: { remaining: 6.54, unit: 'usd' } },
    ]);

    // The next day's upload carries the balance to the dashboard.
    await d.services.clock.sleep(DAY);
    expect(await d.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(uploads.length).toBeGreaterThan(0);
    expect((await dashboard(webToken)).balances).toEqual([
      expect.objectContaining({ provider: 'openrouter', remaining: 6.54, unit: 'usd' }),
    ]);
  });
});
