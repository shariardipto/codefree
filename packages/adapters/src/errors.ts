// SPDX-License-Identifier: Apache-2.0
// Provider failures (doc/04-gateway.md, pipeline step 4): what kind of failure it was, whether another route can
// help, and how long the provider asked us to wait. The router turns these into cooldowns and failover.
import { cleanErrorMessage, type FailureKind, worthRetryingElsewhere } from '@codefree/shared';

const SECOND = 1_000;
const MAX_WAIT_MS = 24 * 60 * 60 * SECOND;
const MAX_BODY_CHARS = 16_384;
/** Bounds for walking an untrusted error body. */
const MAX_BODY_DEPTH = 8;
const MAX_BODY_NODES = 500;

export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  readonly kind: FailureKind;
  readonly status: number | undefined;
  /** How long the provider asked us to wait, in ms (0 means "now"). */
  readonly retryAfterMs: number | undefined;
  /** Whether another route might succeed (see worthRetryingElsewhere). */
  readonly retryElsewhere: boolean;

  constructor(
    kind: FailureKind,
    message: string,
    details: { status?: number; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.kind = kind;
    this.status = details.status;
    this.retryAfterMs = details.retryAfterMs;
    this.retryElsewhere = worthRetryingElsewhere(kind);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Durations

const UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  millisecond: 1,
  milliseconds: 1,
  s: SECOND,
  sec: SECOND,
  secs: SECOND,
  second: SECOND,
  seconds: SECOND,
  m: 60 * SECOND,
  min: 60 * SECOND,
  mins: 60 * SECOND,
  minute: 60 * SECOND,
  minutes: 60 * SECOND,
  h: 3_600 * SECOND,
  hr: 3_600 * SECOND,
  hrs: 3_600 * SECOND,
  hour: 3_600 * SECOND,
  hours: 3_600 * SECOND,
};
// Longer spellings first, so `ms` isn't read as minutes and `min` isn't read as `m` + garbage.
const UNIT = 'milliseconds?|ms|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s';
const AMOUNT = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT})(?![a-z])`, 'y');
const SEPARATOR = /\s*(?:,|and)?\s*/y;

/** Reads `<amount><unit>` pairs from `start`, e.g. "1m26s", "2 minutes, 30 seconds". Stops at anything else. */
function readDuration(text: string, start: number): { ms: number; end: number } | undefined {
  let ms = 0;
  let found = false;
  let pos = start;
  for (;;) {
    AMOUNT.lastIndex = pos;
    const m = AMOUNT.exec(text);
    if (!m) break;
    ms += Number(m[1]) * (UNIT_MS[m[2] as string] ?? 0);
    found = true;
    pos = AMOUNT.lastIndex;
    SEPARATOR.lastIndex = pos;
    const sep = SEPARATOR.exec(text);
    if (sep && sep[0].length > 0) {
      AMOUNT.lastIndex = SEPARATOR.lastIndex;
      if (!AMOUNT.test(text)) break; // a separator not followed by another amount ends the duration
      pos = SEPARATOR.lastIndex;
    }
  }
  return found ? { ms, end: pos } : undefined;
}

/** A whole string that is only a duration: "12s", "1m26s", "1.5 seconds", "1 hour and 5 minutes". Bare numbers are seconds. */
export function parseDuration(text: string): number | undefined {
  const t = text.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t) * SECOND;
  const d = readDuration(t, 0);
  return d && d.end === t.length ? d.ms : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// How long to wait

const clampWait = (ms: number): number => Math.min(MAX_WAIT_MS, Math.max(0, Math.round(ms)));

/** A reset value from a header: delta seconds, epoch seconds, a duration ("6m0s") or a date. Returns a wait in ms. */
function resetWait(value: string, now: number): number | undefined {
  const v = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(v)) {
    const n = Number(v);
    return n > 1e9 ? n * SECOND - now : n * SECOND;
  }
  const duration = parseDuration(v);
  if (duration !== undefined) return duration;
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : at - now;
}

/** Per-window headers: [remaining, reset]. On a 429 the exhausted window (remaining 0) is what we wait for. */
const WINDOW_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['x-ratelimit-remaining-requests', 'x-ratelimit-reset-requests'],
  ['x-ratelimit-remaining-tokens', 'x-ratelimit-reset-tokens'],
  ['anthropic-ratelimit-requests-remaining', 'anthropic-ratelimit-requests-reset'],
  ['anthropic-ratelimit-tokens-remaining', 'anthropic-ratelimit-tokens-reset'],
  ['anthropic-ratelimit-input-tokens-remaining', 'anthropic-ratelimit-input-tokens-reset'],
  ['anthropic-ratelimit-output-tokens-remaining', 'anthropic-ratelimit-output-tokens-reset'],
];

function waitFromHeaders(headers: Headers, now: number): number | undefined {
  const ms = headers.get('retry-after-ms')?.trim();
  if (ms && /^\d+(?:\.\d+)?$/.test(ms)) return Number(ms);
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const wait = resetWait(retryAfter, now);
    if (wait !== undefined) return wait;
  }
  let longest: number | undefined;
  for (const [remaining, reset] of WINDOW_HEADERS) {
    if (headers.get(remaining)?.trim() !== '0') continue;
    const value = headers.get(reset);
    const wait = value === null ? undefined : resetWait(value, now);
    if (wait !== undefined) longest = Math.max(longest ?? 0, wait);
  }
  return longest;
}

const RETRY_FIELD = /^retry[-_]?(?:after|delay)$/i;

/** Walks a parsed error body (bounded) for fields such as Google's `retryDelay: "37s"` or `retry_after: 4`. */
function waitFromBody(body: unknown): number | undefined {
  const seen = new Set<object>();
  let budget = MAX_BODY_NODES;
  const visit = (node: unknown, depth: number): number | undefined => {
    if (node === null || typeof node !== 'object' || depth > MAX_BODY_DEPTH || budget-- <= 0)
      return undefined;
    if (seen.has(node)) return undefined;
    seen.add(node);
    for (const [key, value] of Object.entries(node)) {
      if (RETRY_FIELD.test(key)) {
        if (typeof value === 'number' && Number.isFinite(value)) return value * SECOND;
        if (typeof value === 'string') {
          const ms = parseDuration(value);
          if (ms !== undefined) return ms;
        }
      }
      const inner = visit(value, depth + 1);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  return visit(body, 0);
}

const PROSE = /\b(?:try again|retry|wait|available again|resets?)\s+(?:in|after)\s+/gi;

/** Waits stated in prose: "Please try again in 1m26s", "retry after 30 seconds", "quota resets in 2 hours". */
function waitFromText(text: string): number | undefined {
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(PROSE)) {
    const d = readDuration(lower, (m.index ?? 0) + m[0].length);
    if (d) return d.ms;
  }
  return undefined;
}

/**
 * How long the provider asked us to wait, in ms, or undefined when it didn't say. Headers win over the body, and
 * the body's fields win over its prose. Waits are clamped to [0, 24 h].
 */
export function retryAfterFrom(
  headers: Headers,
  body: unknown,
  text: string,
  now = Date.now(),
): number | undefined {
  const wait = waitFromHeaders(headers, now) ?? waitFromBody(body) ?? waitFromText(text);
  return wait === undefined ? undefined : clampWait(wait);
}

// ---------------------------------------------------------------------------------------------------------------
// What kind of failure

const MODEL_GONE =
  /decommissioned|deprecated and (?:is )?no longer|unknown model|no such model|model[^.\n]{0,60}(?:not found|does not exist|not available|unavailable|not supported)/;
const TOO_LONG =
  /context[_ ](?:length|window)|maximum context|too many tokens|prompt is too long|input is too long|reduce the length|exceeds the (?:context|maximum|max)/;
const FILTERED =
  /content[_ ]?(?:filter|policy|management)|safety (?:system|settings|filter)|flagged|blocked by/;
const OUT_OF_ALLOWANCE =
  /quota|per day|daily|credit|billing|insufficient (?:funds|balance|credits)|exceeded your current|payment required/;
const BUSY = /overloaded|capacity|temporarily unavailable|too busy/;

const PAID_PLAN =
  /(?:requires?|needs?) (?:a |an )?(?:paid|billing|payment|upgraded)|paid (?:plan|tier|account|subscription|model)|upgrade (?:your|to a) (?:plan|account|tier)|not available (?:on|in|for) (?:the |your )?free|payment (?:required|method)|add (?:a )?payment|insufficient (?:funds|balance|credits)|credit balance|billing/;

/**
 * Whether a provider's answer says the request needs a paid plan (ADR-045): a 402, or a refusal whose message asks
 * for payment, billing or an upgrade. A rate limit or a server error never does: that means wait.
 */
export function needsPaidPlan(status: number | undefined, message: string): boolean {
  if (status === 402) return true;
  if (status === undefined || status === 429 || status >= 500) return false;
  return status >= 400 && PAID_PLAN.test(message.toLowerCase());
}

/** Maps an HTTP status and the provider's message to a FailureKind. */
export function classifyFailure(status: number | undefined, message: string): FailureKind {
  const text = message.toLowerCase();
  if (status === undefined) return 'network';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'model_unavailable';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 413) return 'context_overflow';
  if (status === 402) return 'quota_exhausted';
  if (status === 429) return OUT_OF_ALLOWANCE.test(text) ? 'quota_exhausted' : 'rate_limited';
  if (status === 503 || status === 529) return 'overloaded';
  if (status >= 500) return BUSY.test(text) ? 'overloaded' : 'server';
  if (status === 400 || status === 409 || status === 422) {
    if (MODEL_GONE.test(text)) return 'model_unavailable';
    if (TOO_LONG.test(text)) return 'context_overflow';
    if (FILTERED.test(text)) return 'content_filtered';
    if (/credit balance|billing|insufficient (?:funds|balance|credits)/.test(text)) return 'quota_exhausted';
    return 'invalid_request';
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------------------------------------------
// From a response

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The human-readable part of the usual error body shapes. */
function messageOf(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const b = body as Record<string, unknown>;
  const error = b.error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  for (const key of ['message', 'detail', 'error_description']) {
    if (typeof b[key] === 'string') return b[key] as string;
  }
  const first = Array.isArray(b.errors) ? b.errors[0] : undefined;
  return first && typeof first === 'object' && typeof first.message === 'string' ? first.message : undefined;
}

/** Reads a failed response (body capped at 16 KB) into a classified, redacted ProviderError. */
export async function providerErrorFromResponse(res: Response, now = Date.now()): Promise<ProviderError> {
  const text = (await res.text().catch(() => '')).slice(0, MAX_BODY_CHARS);
  const body = parseJson(text);
  const detail = messageOf(body) ?? text;
  const kind = classifyFailure(res.status, detail);
  const retryAfterMs = retryAfterFrom(res.headers, body, detail, now);
  const summary = cleanErrorMessage(detail) || res.statusText || 'no details';
  return new ProviderError(kind, `${res.status}: ${summary}`, {
    status: res.status,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}
