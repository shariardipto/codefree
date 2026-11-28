// SPDX-License-Identifier: Apache-2.0
// What went wrong with a provider call, in one vocabulary: the adapters detect it, the router reacts to it
// (doc/04-gateway.md, pipeline step 4).

export const FAILURE_KINDS = [
  'auth', // the key is invalid, revoked or not allowed this model
  'rate_limited', // a short request or token window is full
  'quota_exhausted', // a daily or monthly allowance, or the credit balance, is used up
  'overloaded', // the provider is shedding load
  'server', // any other provider-side error
  'timeout',
  'network',
  'context_overflow', // the request is too long for this model
  'model_unavailable', // the model doesn't exist, or not for this key
  'invalid_request', // the request itself is wrong; every route would refuse it
  'content_filtered', // the provider refused the content
  'unknown',
] as const;

export type FailureKind = (typeof FAILURE_KINDS)[number];

const KINDS: ReadonlySet<string> = new Set(FAILURE_KINDS);
const FINAL: ReadonlySet<FailureKind> = new Set(['invalid_request', 'content_filtered']);

export function isFailureKind(value: unknown): value is FailureKind {
  return typeof value === 'string' && KINDS.has(value);
}

/** Whether another route (key, model or provider) might succeed where this failure happened. */
export function worthRetryingElsewhere(kind: FailureKind): boolean {
  return !FINAL.has(kind);
}
