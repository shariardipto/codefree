// SPDX-License-Identifier: Apache-2.0
// Usage for the dashboard (ADR-043; doc/07-clients.md, CLI). Once a day a signed-in device uploads its tokens and
// requests per day, provider and model since its last upload (the last uploaded day again: it was only part of a day
// then, and the server replaces this device's part), and any balance its providers report to the user's keys. With
// neither, nothing is sent. Nothing per request ever leaves the machine.
import { canReadBalance, readBalance } from '@codefree/adapters';
import { clientSchema as c } from '@codefree/db/client';
import { PROVIDERS } from '@codefree/registry';
import { gte } from 'drizzle-orm';
import { authedApi, type Ctx, sessionToken } from './commands/common.js';
import { getMeta, setMeta } from './local.js';
import type { Services } from './services.js';
import { keyValue } from './settings-sync.js';

const DAY = 86_400_000;
/** The most days one upload carries (the API takes 40). */
export const UPLOAD_DAYS = 40;

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const startOfDay = (time: number) => Date.parse(`${isoDay(time)}T00:00:00Z`);

export interface DayTotals {
  day: string;
  usage: Array<{
    provider: string;
    model: string;
    input_tokens: number;
    output_tokens: number;
    requests: number;
    /** ADR-051: failed requests, and averages over the successful ones. */
    failures: number;
    latency_ms?: number;
    ttft_ms?: number;
  }>;
  tools: Array<{ tool: string; requests: number; failures: number }>;
}

/**
 * This machine's totals per day (UTC) since `since`: per provider and model, successful requests, failures, all
 * tokens, and the successful requests' average latency and time to first token; per tool, requests and failures.
 */
export async function dailyTotals(services: Services, since: number): Promise<DayTotals[]> {
  const db = await services.db();
  const rows = await db.select().from(c.usageLog).where(gte(c.usageLog.at, since));
  type Sum = DayTotals['usage'][number] & { latencySum: number; ttftSum: number; ttftCount: number };
  const days = new Map<
    string,
    { models: Map<string, Sum>; tools: Map<string, DayTotals['tools'][number]> }
  >();
  for (const row of rows) {
    const day = isoDay(row.at);
    const entry = days.get(day) ?? { models: new Map(), tools: new Map() };
    const key = `${row.provider}\u0000${row.model}`;
    const total = entry.models.get(key) ?? {
      provider: row.provider,
      model: row.model,
      input_tokens: 0,
      output_tokens: 0,
      requests: 0,
      failures: 0,
      latencySum: 0,
      ttftSum: 0,
      ttftCount: 0,
    };
    total.input_tokens += row.inputTokens ?? 0;
    total.output_tokens += row.outputTokens ?? 0;
    if (row.errorKind) total.failures += 1;
    else {
      total.requests += 1;
      total.latencySum += row.latencyMs ?? 0;
      if (row.ttftMs !== null && row.ttftMs !== undefined) {
        total.ttftSum += row.ttftMs;
        total.ttftCount += 1;
      }
    }
    entry.models.set(key, total);
    const tool = row.tool ?? 'unknown';
    const t = entry.tools.get(tool) ?? { tool, requests: 0, failures: 0 };
    if (row.errorKind) t.failures += 1;
    else t.requests += 1;
    entry.tools.set(tool, t);
    days.set(day, entry);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, { models, tools }]) => ({
      day,
      usage: [...models.values()]
        .filter((u) => u.requests + u.failures > 0 || u.input_tokens + u.output_tokens > 0)
        .sort((a, b) => b.input_tokens + b.output_tokens - (a.input_tokens + a.output_tokens))
        .slice(0, 100)
        .map(({ latencySum, ttftSum, ttftCount, ...u }) => ({
          ...u,
          ...(u.requests > 0 ? { latency_ms: Math.round(latencySum / u.requests) } : {}),
          ...(ttftCount > 0 ? { ttft_ms: Math.round(ttftSum / ttftCount) } : {}),
        })),
      tools: [...tools.values()].sort((a, b) => b.requests - a.requests).slice(0, 30),
    }))
    .filter((d) => d.usage.length > 0);
}

/** What the providers say is left on this machine's keys, straight from each provider (never through Codefree). */
export async function currentBalances(
  services: Services,
): Promise<Array<{ provider: string; remaining: number; unit: string; checked: string }>> {
  const db = await services.db();
  const out = new Map<string, { provider: string; remaining: number; unit: string; checked: string }>();
  for (const conn of await db.select().from(c.connection)) {
    const provider = conn.providerId ?? '';
    const enabled = (conn.discovery as { enabled?: boolean } | null)?.enabled !== false;
    if (!enabled || out.has(provider) || !canReadBalance(provider)) continue;
    const apiKey = await keyValue(services, conn.id);
    const baseUrl = conn.baseUrl ?? PROVIDERS.find((p) => p.id === provider)?.baseUrl;
    if (!apiKey || !baseUrl) continue;
    const balance = await readBalance(provider, { baseUrl, apiKey, fetch: services.fetch });
    if (balance)
      out.set(provider, { provider, ...balance, checked: new Date(services.clock.now()).toISOString() });
  }
  return [...out.values()];
}

/**
 * Uploads usage if this machine hasn't today (`force` uploads anyway). 'nothing' when there was nothing to send, which
 * also counts as done for the day.
 */
export async function uploadUsageIfDue(
  ctx: Ctx,
  options: { force?: boolean } = {},
): Promise<'uploaded' | 'nothing' | 'done_today' | 'local'> {
  const { services } = ctx;
  if (!(await sessionToken(services))) return 'local';
  const db = await services.db();
  const now = services.clock.now();
  const today = isoDay(now);
  const last = await getMeta<string>(db, 'usage_uploaded_day');
  if (!options.force && last === today) return 'done_today';
  const earliest = now - (UPLOAD_DAYS - 1) * DAY;
  const from = last ? Math.max(Date.parse(`${last}T00:00:00Z`), startOfDay(earliest)) : startOfDay(earliest);
  const days = await dailyTotals(services, from);
  const balances = await currentBalances(services);
  if (days.length > 0 || balances.length > 0)
    await (await authedApi(ctx)).call('/api/v1/usage', { method: 'POST', body: { days, balances } });
  await setMeta(db, 'usage_uploaded_day', today);
  return days.length > 0 || balances.length > 0 ? 'uploaded' : 'nothing';
}
