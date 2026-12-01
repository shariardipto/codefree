// SPDX-License-Identifier: Apache-2.0
// What a provider says is left on the user's own key (ADR-043; doc/04-gateway.md, balances). Only providers that
// publish an endpoint for it have a reader; for the rest, nothing is known and nothing is guessed. Called from the
// user's device with their key, never from Codefree's server. A failure is "unknown", never an error.

export interface Balance {
  remaining: number;
  /** A currency code in lower case (`usd`, `cny`) or `credits`. */
  unit: string;
}

interface ReadOptions {
  /** The connection's base URL (the manifest's, or the user's override). */
  baseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
}

type Reader = (options: ReadOptions) => Promise<Balance | undefined>;

const round = (n: number) => Math.round(n * 100) / 100;

async function json(options: ReadOptions, url: string): Promise<unknown> {
  const res = await options.fetch(url, {
    headers: { authorization: `Bearer ${options.apiKey}`, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok ? res.json() : undefined;
}

const READERS: Readonly<Record<string, Reader>> = {
  // GET {base}/credits → {data: {total_credits, total_usage}} (US dollars).
  openrouter: async (options) => {
    const body = (await json(options, `${options.baseUrl.replace(/\/$/, '')}/credits`)) as
      | { data?: { total_credits?: number; total_usage?: number } }
      | undefined;
    const data = body?.data;
    if (typeof data?.total_credits !== 'number' || typeof data.total_usage !== 'number') return undefined;
    return { remaining: round(data.total_credits - data.total_usage), unit: 'usd' };
  },
  // GET {origin}/user/balance → {balance_infos: [{currency, total_balance}]}.
  deepseek: async (options) => {
    const body = (await json(options, `${new URL(options.baseUrl).origin}/user/balance`)) as
      | { balance_infos?: Array<{ currency?: string; total_balance?: string | number }> }
      | undefined;
    const info = body?.balance_infos?.[0];
    const remaining = Number(info?.total_balance);
    if (!info?.currency || !Number.isFinite(remaining)) return undefined;
    return { remaining: round(remaining), unit: info.currency.toLowerCase() };
  },
};

/** Whether a provider reports what's left on a key. */
export const canReadBalance = (providerId: string): boolean => providerId in READERS;

/** What's left on the key, or undefined when the provider doesn't say, or the call fails. */
export async function readBalance(providerId: string, options: ReadOptions): Promise<Balance | undefined> {
  const reader = READERS[providerId];
  if (!reader) return undefined;
  try {
    return await reader(options);
  } catch {
    return undefined;
  }
}
