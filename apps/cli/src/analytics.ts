// SPDX-License-Identifier: Apache-2.0
// This device's analytics and request log (ADR-050, ADR-051; doc/07-clients.md, analytics):
//   - analytics: calls, success rate, tokens, latency and time to first token (p50 and p95), by provider, model and
//     tool, over 24 hours or 7, 30 or 90 days, with a series for the charts
//   - requestLog: the log's rows, newest first, with filters
//   - keepPrompts: whether the gateway keeps the last user message (off unless the user turns it on, on this device)
//   - pruneLog: the log keeps 90 days
// Each row is one call to a provider, so a request that fell back counts once per provider it tried. Nothing here
// leaves the device: the website's numbers come from the daily totals (usage-upload.ts).

import { clientSchema as c } from '@codefree/db/client';
import { and, desc, eq, gte, isNotNull, isNull, lt, type SQL } from 'drizzle-orm';
import { getMeta, setMeta } from './local.js';
import type { Services } from './services.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const LOG_DAYS = 90;

export const RANGES = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY, '90d': 90 * DAY } as const;
export type Range = keyof typeof RANGES;
export const isRange = (value: unknown): value is Range => typeof value === 'string' && value in RANGES;

export interface Totals {
  /** Calls to providers. */
  requests: number;
  failures: number;
  /** Successful calls' share, or null before the first. */
  success_rate: number | null;
  input_tokens: number;
  output_tokens: number;
  /** Successful calls only; null when there are none. */
  latency_p50: number | null;
  latency_p95: number | null;
  ttft_p50: number | null;
  ttft_p95: number | null;
}

export interface Group extends Totals {
  /** A provider, `provider/model`, or a tool. */
  key: string;
}

export interface Analytics {
  range: Range;
  totals: Totals;
  by_provider: Group[];
  by_model: Group[];
  by_tool: Group[];
  /** Hours over 24 hours, days otherwise (UTC), oldest first. */
  series: Array<{ label: string; requests: number; failures: number; tokens: number }>;
}

type Row = typeof c.usageLog.$inferSelect;

/** The value below which `share` of the sorted values fall (nearest rank). */
const percentile = (sorted: readonly number[], share: number): number | null =>
  sorted.length === 0
    ? null
    : (sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] as number);

function totalsOf(rows: readonly Row[]): Totals {
  const ok = rows.filter((r) => !r.errorKind);
  const latency = ok.map((r) => r.latencyMs ?? 0).sort((a, b) => a - b);
  const ttft = ok.flatMap((r) => (r.ttftMs === null ? [] : [r.ttftMs])).sort((a, b) => a - b);
  return {
    requests: rows.length,
    failures: rows.length - ok.length,
    success_rate: rows.length > 0 ? ok.length / rows.length : null,
    input_tokens: rows.reduce((n, r) => n + (r.inputTokens ?? 0), 0),
    output_tokens: rows.reduce((n, r) => n + (r.outputTokens ?? 0), 0),
    latency_p50: percentile(latency, 0.5),
    latency_p95: percentile(latency, 0.95),
    ttft_p50: percentile(ttft, 0.5),
    ttft_p95: percentile(ttft, 0.95),
  };
}

function groupBy(rows: readonly Row[], key: (r: Row) => string): Group[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups]
    .map(([k, list]) => ({ key: k, ...totalsOf(list) }))
    .sort((a, b) => b.requests - a.requests || a.key.localeCompare(b.key));
}

export async function analytics(services: Services, range: Range): Promise<Analytics> {
  const db = await services.db();
  const now = services.clock.now();
  const span = RANGES[range];
  const rows = await db
    .select()
    .from(c.usageLog)
    .where(gte(c.usageLog.at, now - span));
  const step = range === '24h' ? HOUR : DAY;
  const first = Math.floor((now - span) / step) * step + step;
  const series = [];
  for (let start = first; start <= now; start += step) {
    const mine = rows.filter((r) => r.at >= start && r.at < start + step);
    const iso = new Date(start).toISOString();
    series.push({
      label: range === '24h' ? iso.slice(11, 13) : iso.slice(5, 10),
      requests: mine.length,
      failures: mine.filter((r) => r.errorKind).length,
      tokens: mine.reduce((n, r) => n + (r.inputTokens ?? 0) + (r.outputTokens ?? 0), 0),
    });
  }
  return {
    range,
    totals: totalsOf(rows),
    by_provider: groupBy(rows, (r) => r.provider),
    by_model: groupBy(rows, (r) => `${r.provider}/${r.model}`),
    by_tool: groupBy(rows, (r) => r.tool ?? 'unknown'),
    series,
  };
}

export interface LogFilter {
  range?: Range;
  provider?: string;
  model?: string;
  tool?: string;
  status?: 'ok' | 'error';
  /** Up to 1,000; 100 by default. */
  limit?: number;
}

export interface LogRow {
  at: string;
  tool: string | null;
  requested: string | null;
  provider: string;
  model: string;
  /** The status sent back, on a request's last call; null on a call that fell back. */
  status: number | null;
  error_kind: string | null;
  error: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  ttft_ms: number | null;
  route: string | null;
  prompt: string | null;
}

export async function requestLog(services: Services, filter: LogFilter = {}): Promise<LogRow[]> {
  const db = await services.db();
  const where: SQL[] = [gte(c.usageLog.at, services.clock.now() - RANGES[filter.range ?? '7d'])];
  if (filter.provider) where.push(eq(c.usageLog.provider, filter.provider));
  if (filter.model) where.push(eq(c.usageLog.model, filter.model));
  if (filter.tool) where.push(eq(c.usageLog.tool, filter.tool));
  if (filter.status === 'ok') where.push(isNull(c.usageLog.errorKind));
  if (filter.status === 'error') where.push(isNotNull(c.usageLog.errorKind));
  const limit = Math.min(1000, Math.max(1, Math.floor(filter.limit ?? 100)));
  const rows = await db
    .select()
    .from(c.usageLog)
    .where(and(...where))
    .orderBy(desc(c.usageLog.at), desc(c.usageLog.id))
    .limit(limit);
  return rows.map((r) => ({
    at: new Date(r.at).toISOString(),
    tool: r.tool,
    requested: r.requested,
    provider: r.provider,
    model: r.model,
    status: r.status,
    error_kind: r.errorKind,
    error: r.error,
    input_tokens: r.inputTokens,
    output_tokens: r.outputTokens,
    latency_ms: r.latencyMs,
    ttft_ms: r.ttftMs,
    route: r.route,
    prompt: r.prompt,
  }));
}

/** Whether the gateway keeps prompt text in this device's log. */
export async function keepPrompts(services: Services): Promise<boolean> {
  return (await getMeta<boolean>(await services.db(), 'log_prompts')) === true;
}

/** Turns keeping prompts on or off; off also removes the prompts kept so far. */
export async function setKeepPrompts(services: Services, on: boolean): Promise<void> {
  const db = await services.db();
  await setMeta(db, 'log_prompts', on);
  if (!on) await db.update(c.usageLog).set({ prompt: null }).where(isNotNull(c.usageLog.prompt));
}

/** Removes rows older than 90 days. */
export async function pruneLog(services: Services): Promise<void> {
  const db = await services.db();
  await db.delete(c.usageLog).where(lt(c.usageLog.at, services.clock.now() - LOG_DAYS * DAY));
}
