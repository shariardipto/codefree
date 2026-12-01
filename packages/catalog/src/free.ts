// SPDX-License-Identifier: Apache-2.0
// The free list (doc/04-gateway.md, free list; ADR-045, ADR-046): which of a provider's models are free, how they
// stay free, and their size class. The catalog build applies it to the known models, and the server and clients
// apply the same rule to the provider's live model list. Paid models stay in the data, without `free`, and hidden.
import { complete, needsPaidPlan, type ProviderEndpoint, ProviderError } from '@codefree/adapters';
import type { FreeRule, SizeClass } from './schema.js';

/** `*` matches anything; ids compare without case. */
export function matchesId(pattern: string, id: string): boolean {
  if (!pattern.includes('*')) return pattern.toLowerCase() === id.toLowerCase();
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`, 'i').test(id);
}

const matchesAny = (patterns: readonly string[] | undefined, id: string) =>
  (patterns ?? []).some((p) => matchesId(p, id));

/**
 * A size class from the largest parameter count in the id ("qwen3-235b-a22b" is 235B): frontier from 300B, large
 * from 70B, medium from 20B, small below. Without one, medium.
 */
export function sizeFromId(id: string): SizeClass {
  const counts = [...id.toLowerCase().matchAll(/(?:^|[^a-z0-9.])[a-z]?(\d+(?:\.\d+)?)b(?![a-z])/g)].map((m) =>
    Number(m[1]),
  );
  if (counts.length === 0) return 'medium';
  const billions = Math.max(...counts);
  if (billions >= 300) return 'frontier';
  if (billions >= 70) return 'large';
  if (billions >= 20) return 'medium';
  return 'small';
}

export interface PricedModel {
  id: string;
  /** USD per million tokens, from the provider's own list where it has one. */
  pricing?: { input?: number; output?: number };
}

export interface FreeStatus {
  kind: 'model' | 'plan';
  size: SizeClass;
}

const priced = (m: PricedModel) => (m.pricing?.input ?? 0) > 0 || (m.pricing?.output ?? 0) > 0;
const zeroPriced = (m: PricedModel) => m.pricing?.input === 0 && m.pricing?.output === 0;

/** Whether the rule makes this model free, and its size class; null for a paid or unknown model. */
export function freeStatus(rule: FreeRule | undefined, model: PricedModel): FreeStatus | null {
  if (!rule || matchesAny(rule.exclude, model.id)) return null;
  const listed =
    rule.rule === 'all' ||
    (rule.rule === 'zero-price' && zeroPriced(model)) ||
    (rule.rule === 'named' && matchesAny(rule.ids, model.id));
  // A free model is never billed, so a price above zero means it isn't one. A free plan's models carry the paid
  // plan's prices, which don't apply while billing is off.
  if (!listed || (rule.kind === 'model' && priced(model))) return null;
  const size =
    (Object.entries(rule.sizes ?? {}) as Array<[SizeClass, string[]]>).find(([, ids]) =>
      matchesAny(ids, model.id),
    )?.[0] ?? sizeFromId(model.id);
  return { kind: rule.kind, size };
}

export type FreeCheckStatus = 'ok' | 'paid';

export interface FreeCheck {
  status: FreeCheckStatus;
  /** YYYY-MM-DD */
  checked: string;
}

/**
 * The nightly free-model probe: one short request with the maintainer's free key (or none for a keyless
 * provider). An answer is `ok`; a "needs a paid plan" answer is `paid`, which hides the model until a later probe
 * says `ok`. Anything else (a rate limit, a bad key, a server error) says nothing about the plan and records nothing.
 */
export async function probeFree(
  endpoint: ProviderEndpoint,
  model: string,
  options: { apiKey?: string; fetch?: typeof fetch; today: string },
): Promise<{ result?: FreeCheck; detail: string }> {
  try {
    await complete(
      endpoint,
      {
        model,
        system: [],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with the word OK.' }] }],
        maxOutputTokens: 16,
        stream: false,
      },
      {
        ...(options.apiKey ? { apiKey: options.apiKey } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        signal: AbortSignal.timeout(60_000),
      },
    );
    return { result: { status: 'ok', checked: options.today }, detail: 'answered' };
  } catch (error) {
    if (error instanceof ProviderError && needsPaidPlan(error.status, error.message))
      return {
        result: { status: 'paid', checked: options.today },
        detail: `needs a paid plan: ${error.message}`,
      };
    const kind = error instanceof ProviderError ? error.kind : 'network';
    return { detail: `skipped: ${kind}` };
  }
}
