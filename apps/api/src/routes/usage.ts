// SPDX-License-Identifier: Apache-2.0
// Daily usage totals for the dashboard (ADR-043; doc/08-data-api.md, usage).
//   POST /api/v1/usage       a device's totals for some days (tokens in and out, and requests, per provider and
//                            model), and any balances its providers reported. Only devices: the website runs no AI
//   GET  /api/v1/usage?days= the account's totals for the last `days` days (1 to 90): per day, per model, balances
// One row per user per month (usage_month): an upload writes each month it touches once, and a 90-day read is at
// most four rows. A device's part of a day is replaced, never added to, so a repeat upload doesn't count twice.
import { serverSchema as s } from '@codefree/db';
import { CodefreeError } from '@codefree/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { type AppContext, type AppEnv, jsonBody, limitWrites, nowOf, requireCaller } from '../http.js';

const DAY = 24 * 60 * 60 * 1000;
/** How far back the dashboard looks, and how long rows are kept (housekeeping.ts). */
export const USAGE_DAYS = 90;
/** A month row's cap as JSON: about 30 days of a heavy user's models on a few devices. */
export const USAGE_MONTH_MAX_BYTES = 32 * 1024;

const count = z.number().int().min(0).max(1e12);
const Upload = z.object({
  days: z
    .array(
      z.object({
        day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        usage: z
          .array(
            z.object({
              provider: z.string().min(1).max(64),
              model: z.string().min(1).max(200),
              input_tokens: count,
              output_tokens: count,
              requests: count,
            }),
          )
          .max(100),
      }),
    )
    .max(40),
  balances: z
    .array(
      z.object({
        provider: z.string().min(1).max(64),
        remaining: z.number().finite(),
        unit: z.string().min(1).max(16),
        checked: z.string().min(1).max(40),
      }),
    )
    .max(50)
    .optional(),
});

/** One provider and model's totals: [provider, model, input tokens, output tokens, requests]. */
type Entry = [string, string, number, number, number];
interface MonthData {
  /** By day of the month ("01" to "31"), then device id. */
  days: Record<string, Record<string, Entry[]>>;
  /** The latest balance per provider: [remaining, unit, checked]. */
  balances?: Record<string, [number, string, string]>;
}

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const monthOf = (day: string) => day.slice(0, 7);

/** The months a range of days touches, oldest first. */
function monthsBetween(first: string, last: string): string[] {
  const months: string[] = [];
  const at = new Date(`${monthOf(first)}-01T00:00:00Z`);
  while (isoDay(at.getTime()).slice(0, 7) <= monthOf(last)) {
    months.push(isoDay(at.getTime()).slice(0, 7));
    at.setUTCMonth(at.getUTCMonth() + 1);
  }
  return months;
}

const isDevice = (kind: string | undefined) => kind !== undefined && kind !== 'web';

/** Writes one month for one device, re-reading and retrying if another device wrote it in between. */
async function writeMonth(
  c: AppContext,
  userId: string,
  month: string,
  change: (data: MonthData) => void,
): Promise<void> {
  const { db } = c.var.deps;
  const where = and(eq(s.usageMonth.userId, userId), eq(s.usageMonth.month, month));
  for (let attempt = 0; attempt < 3; attempt++) {
    const [row] = await db.select().from(s.usageMonth).where(where);
    const data: MonthData = row ? (JSON.parse(row.data) as MonthData) : { days: {} };
    change(data);
    const text = JSON.stringify(data);
    if (new TextEncoder().encode(text).length > USAGE_MONTH_MAX_BYTES)
      throw new CodefreeError('item_too_large', `Usage for ${month} is past what one account keeps.`);
    const now = nowOf(c);
    const written = row
      ? await db
          .update(s.usageMonth)
          .set({ data: text, version: row.version + 1, updatedAt: now })
          .where(and(where, eq(s.usageMonth.version, row.version)))
          .returning({ month: s.usageMonth.month })
      : await db
          .insert(s.usageMonth)
          .values({ userId, month, data: text, version: 1, updatedAt: now })
          .onConflictDoNothing()
          .returning({ month: s.usageMonth.month });
    if (written.length > 0) return;
  }
  throw new CodefreeError('version_conflict', 'Usage was being written elsewhere. Try again.');
}

export function usageRoutes(app: Hono<AppEnv>): void {
  app.post('/api/v1/usage', async (c) => {
    const caller = await requireCaller(c);
    if (!isDevice(caller.kind) || !caller.device)
      throw new CodefreeError('forbidden', 'Only an app that makes AI requests uploads usage.');
    const userId = caller.user.id;
    const deviceId = caller.device.id;
    await limitWrites(c, userId);
    const upload = await jsonBody(c, Upload);
    const now = nowOf(c);
    const oldest = isoDay(now - (USAGE_DAYS + 2) * DAY);
    const newest = isoDay(now + DAY);
    const byMonth = new Map<string, Map<string, Entry[]>>();
    for (const { day, usage } of upload.days) {
      if (Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || day < oldest || day > newest)
        throw new CodefreeError('invalid_request', `days: ${day} is outside the last ${USAGE_DAYS} days.`);
      // Sums repeats of one provider and model within the day.
      const sums = new Map<string, Entry>();
      for (const u of usage) {
        const key = `${u.provider}\u0000${u.model}`;
        const was = sums.get(key) ?? [u.provider, u.model, 0, 0, 0];
        sums.set(key, [
          u.provider,
          u.model,
          was[2] + u.input_tokens,
          was[3] + u.output_tokens,
          was[4] + u.requests,
        ]);
      }
      const month = byMonth.get(monthOf(day)) ?? new Map<string, Entry[]>();
      month.set(day.slice(8, 10), [...sums.values()]);
      byMonth.set(monthOf(day), month);
    }
    const balances = upload.balances ?? [];
    const current = monthOf(isoDay(now));
    if (balances.length > 0 && !byMonth.has(current)) byMonth.set(current, new Map());
    for (const [month, days] of byMonth) {
      await writeMonth(c, userId, month, (data) => {
        for (const [day, entries] of days) {
          const devices = data.days[day] ?? {};
          if (entries.length > 0) devices[deviceId] = entries;
          else delete devices[deviceId];
          data.days[day] = devices;
        }
        if (month === current && balances.length > 0) {
          data.balances ??= {};
          for (const b of balances) data.balances[b.provider] = [b.remaining, b.unit, b.checked];
        }
      });
    }
    return c.json({ months: [...byMonth.keys()] });
  });

  app.get('/api/v1/usage', async (c) => {
    const caller = await requireCaller(c);
    const userId = caller.user.id;
    const days = Math.min(USAGE_DAYS, Math.max(1, Number(c.req.query('days') ?? 30) || 30));
    const now = nowOf(c);
    const first = isoDay(now - (days - 1) * DAY);
    const last = isoDay(now);
    const rows = await c.var.deps.db
      .select({ month: s.usageMonth.month, data: s.usageMonth.data })
      .from(s.usageMonth)
      .where(and(eq(s.usageMonth.userId, userId), inArray(s.usageMonth.month, monthsBetween(first, last))));
    const perDay = new Map<string, { input_tokens: number; output_tokens: number; requests: number }>();
    const perModel = new Map<string, Entry>();
    const balances: Record<string, [number, string, string]> = {};
    for (const { month, data } of rows.sort((a, b) => a.month.localeCompare(b.month))) {
      const parsed = JSON.parse(data) as MonthData;
      Object.assign(balances, parsed.balances ?? {});
      for (const [dd, devices] of Object.entries(parsed.days)) {
        const day = `${month}-${dd}`;
        if (day < first || day > last) continue;
        for (const entries of Object.values(devices))
          for (const [provider, model, input, output, requests] of entries) {
            const total = perDay.get(day) ?? { input_tokens: 0, output_tokens: 0, requests: 0 };
            total.input_tokens += input;
            total.output_tokens += output;
            total.requests += requests;
            perDay.set(day, total);
            const key = `${provider}\u0000${model}`;
            const was = perModel.get(key) ?? [provider, model, 0, 0, 0];
            perModel.set(key, [provider, model, was[2] + input, was[3] + output, was[4] + requests]);
          }
      }
    }
    return c.json({
      from: first,
      to: last,
      days: [...perDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, t]) => ({ day, ...t })),
      by_model: [...perModel.values()]
        .map(([provider, model, input_tokens, output_tokens, requests]) => ({
          provider,
          model,
          input_tokens,
          output_tokens,
          requests,
        }))
        .sort((a, b) => b.input_tokens + b.output_tokens - (a.input_tokens + a.output_tokens)),
      balances: Object.entries(balances).map(([provider, [remaining, unit, checked]]) => ({
        provider,
        remaining,
        unit,
        checked,
      })),
    });
  });
}

/** The first month kept: rows for months before it are older than about 90 days (housekeeping.ts). */
export const firstKeptMonth = (now: number) => monthOf(isoDay(now - USAGE_DAYS * DAY));
