// SPDX-License-Identifier: Apache-2.0
// Balances (P5-07; ADR-043): the readers parse what OpenRouter and DeepSeek return, with recorded response shapes,
// and anything else is unknown, never an error.
import { describe, expect, it } from 'vitest';
import { canReadBalance, readBalance } from '../src/index.js';

/** A provider that answers one URL with one body, and records what it was asked. */
function provider(url: string, body: unknown, status = 200) {
  const asked: Array<{ url: string; auth: string | null }> = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    asked.push({ url: request.url, auth: request.headers.get('authorization') });
    return request.url === url ? Response.json(body, { status }) : new Response('not found', { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

describe('balances', () => {
  it('reads OpenRouter credits left, in dollars', async () => {
    const p = provider('https://openrouter.ai/api/v1/credits', {
      data: { total_credits: 10, total_usage: 3.456 },
    });
    expect(
      await readBalance('openrouter', {
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or',
        fetch: p.fetch,
      }),
    ).toEqual({ remaining: 6.54, unit: 'usd' });
    expect(p.asked).toEqual([{ url: 'https://openrouter.ai/api/v1/credits', auth: 'Bearer sk-or' }]);
  });

  it('reads the DeepSeek balance in its currency', async () => {
    const p = provider('https://api.deepseek.com/user/balance', {
      is_available: true,
      balance_infos: [
        { currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' },
      ],
    });
    expect(
      await readBalance('deepseek', {
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-ds',
        fetch: p.fetch,
      }),
    ).toEqual({ remaining: 110, unit: 'cny' });
  });

  it('says nothing for providers without a balance endpoint, a refused key or an odd answer', async () => {
    expect(canReadBalance('groq')).toBe(false);
    expect(canReadBalance('openrouter')).toBe(true);
    const fetch = provider('https://openrouter.ai/api/v1/credits', { error: 'no' }, 401).fetch;
    const options = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'bad', fetch };
    expect(await readBalance('openrouter', options)).toBeUndefined();
    expect(await readBalance('groq', options)).toBeUndefined();
    const odd = provider('https://openrouter.ai/api/v1/credits', { data: { total_credits: 'lots' } }).fetch;
    expect(await readBalance('openrouter', { ...options, fetch: odd })).toBeUndefined();
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof globalThis.fetch;
    expect(await readBalance('deepseek', { ...options, fetch: down })).toBeUndefined();
  });
});
