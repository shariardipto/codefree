// SPDX-License-Identifier: Apache-2.0
// Marks a provider's answers leave on this device (ADR-045, ADR-046):
//   - a "needs a paid plan" answer hides that model on this account;
//   - limits reported above the free plan's put a warning on the key, which keeps working.
// They apply here at once and reach the account with the next settings write, so they add no requests (R9).
import { needsPaidPlan } from '@codefree/adapters';
import type { FreeLimits, FreeRule } from '@codefree/catalog';
import type { ClientDb } from '@codefree/db/client';
import type { SettingsChange } from '@codefree/sync';
import { getMeta, setMeta } from './local.js';

export type Mark = Extract<SettingsChange, { op: 'mark_paid_model' | 'mark_paid_plan' }>;

export const pendingMarks = async (db: ClientDb): Promise<Mark[]> =>
  (await getMeta<Mark[]>(db, 'pending_marks')) ?? [];

export const clearMarks = (db: ClientDb) => setMeta(db, 'pending_marks', []);

/** Keeps a mark until the next settings write; false when the same mark is already waiting. */
export async function addMark(db: ClientDb, mark: Mark): Promise<boolean> {
  const marks = await pendingMarks(db);
  const same = (m: Mark) =>
    m.op === mark.op &&
    m.id === mark.id &&
    (m.op !== 'mark_paid_model' || m.model === (mark as typeof m).model);
  if (marks.some(same)) return false;
  await setMeta(db, 'pending_marks', [...marks, mark].slice(-200));
  return true;
}

/** The first limit a provider reports above the free plan's, as one line; undefined when none is. */
export function aboveFreePlan(
  headers: Headers,
  limitHeaders: NonNullable<FreeRule['limit_headers']>,
  limits: FreeLimits | undefined,
): string | undefined {
  for (const [name, header] of Object.entries(limitHeaders) as Array<[keyof FreeLimits, string]>) {
    const reported = Number(headers.get(header));
    const free = limits?.[name];
    if (free !== undefined && Number.isFinite(reported) && reported > free)
      return `${header} is ${reported}, above the free plan's ${free}`;
  }
  return undefined;
}

const modelOf = (body: unknown): string | undefined => {
  if (typeof body !== 'string') return undefined;
  try {
    const model = (JSON.parse(body) as { model?: unknown }).model;
    return typeof model === 'string' ? model : undefined;
  } catch {
    return undefined;
  }
};

/** The connection a provider request goes to, and its provider's free rule. */
export type MarkTarget = (url: string) => { connectionId: string; rule?: FreeRule } | undefined;

/** A fetch that watches provider answers and reports the marks they leave. */
export function watchingFetch(
  inner: typeof fetch,
  target: MarkTarget,
  onMark: (mark: Mark) => Promise<unknown>,
  today: () => string,
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const to = target(url);
    if (!to) return inner(input, init);
    // The adapters send a Request: read its body from a copy, before the original is sent.
    const body =
      typeof init?.body === 'string'
        ? init.body
        : input instanceof Request
          ? await input
              .clone()
              .text()
              .catch(() => undefined)
          : undefined;
    const model = modelOf(body);
    const response = await inner(input, init);
    if (!to || !model) return response;
    if (!response.ok && response.status >= 400 && response.status < 500 && response.status !== 429) {
      const text = await response
        .clone()
        .text()
        .catch(() => '');
      if (needsPaidPlan(response.status, text))
        await onMark({ op: 'mark_paid_model', id: to.connectionId, model });
    } else if (response.ok && to.rule?.limit_headers) {
      const detail = aboveFreePlan(
        response.headers,
        to.rule.limit_headers,
        to.rule.model_limits?.[model] ?? to.rule.limits,
      );
      if (detail) await onMark({ op: 'mark_paid_plan', id: to.connectionId, since: today(), detail });
    }
    return response;
  };
}
