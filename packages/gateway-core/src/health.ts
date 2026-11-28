// SPDX-License-Identifier: Apache-2.0
// Route health: what the gateway learns from real traffic about each route, i.e. one key serving one model
// (doc/04-gateway.md, router state). Kept in memory; snapshot() and restore() let the gateway persist it.
//
// - Outcomes fade with a half-life. The router adapts to congestion (peak hours, incidents) as it happens, with
//   no clock-based rules, and forgives a route once it recovers.
// - Latency is a smoothed average of time to first token and output speed.
// - Usage counts requests and tokens per minute and per UTC day, to stay inside each key's published limits.
// - Cooldowns park a route, or every route on a key, until a given time. FAILURE_POLICY says which and how long.
import type { FailureKind } from '@codefree/shared';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const OUTCOME_HALF_LIFE_MS = 30 * MINUTE;
/** Weight of the newest latency sample in the smoothed average. */
export const LATENCY_SMOOTHING = 0.3;
/** Provider-requested waits are honoured up to this long. */
export const MAX_COOLDOWN_MS = DAY;

export interface RouteRef {
  readonly keyId: string;
  readonly model: string;
}

/** Stable id of a route. Key ids never contain '/', model ids may. */
export const routeKey = (route: RouteRef): string => `${route.keyId}/${route.model}`;
const keyWide = (keyId: string): string => `key:${keyId}`;

export interface Outcomes {
  successes: number;
  failures: number;
}
export interface Latency {
  ttftMs?: number;
  tokensPerSecond?: number;
}
export interface WindowUsage {
  requests: number;
  tokens: number;
}
export interface Usage {
  minute: WindowUsage;
  day: WindowUsage;
}
export interface SuccessSample {
  ttftMs?: number;
  tokensPerSecond?: number;
  outputTokens?: number;
}

export interface FailurePolicy {
  /** What to park: this route, every route on the key, or nothing (the failure was about the request). */
  scope: 'route' | 'key' | 'none';
  /** How long, when the provider didn't say. */
  waitMs: number;
  /** Whether it counts against the route's reliability. Capacity and key problems don't; errors do. */
  counts: boolean;
}

export const FAILURE_POLICY: Readonly<Record<FailureKind, FailurePolicy>> = {
  auth: { scope: 'key', waitMs: HOUR, counts: false },
  rate_limited: { scope: 'route', waitMs: MINUTE, counts: false },
  quota_exhausted: { scope: 'route', waitMs: HOUR, counts: false },
  overloaded: { scope: 'route', waitMs: 20 * SECOND, counts: true },
  server: { scope: 'route', waitMs: 15 * SECOND, counts: true },
  timeout: { scope: 'route', waitMs: 15 * SECOND, counts: true },
  network: { scope: 'route', waitMs: 10 * SECOND, counts: true },
  context_overflow: { scope: 'none', waitMs: 0, counts: false },
  model_unavailable: { scope: 'route', waitMs: 6 * HOUR, counts: false },
  invalid_request: { scope: 'none', waitMs: 0, counts: false },
  content_filtered: { scope: 'none', waitMs: 0, counts: false },
  unknown: { scope: 'route', waitMs: 15 * SECOND, counts: true },
};

/** What the router reads. */
export interface HealthView {
  /** Successes and failures, faded to `now`. */
  outcomes(route: RouteRef, now: number): Outcomes;
  latency(route: RouteRef): Latency;
  usage(route: RouteRef, now: number): Usage;
  /** When the route may be used again; at or before `now` means it is available. Covers key-wide cooldowns. */
  availableAt(route: RouteRef, now: number): number;
}

/** What the router writes, plus persistence. */
export interface HealthStore extends HealthView {
  recordRequest(route: RouteRef, inputTokens: number, now: number): void;
  recordSuccess(route: RouteRef, sample: SuccessSample, now: number): void;
  recordFailure(route: RouteRef, kind: FailureKind, now: number, retryAfterMs?: number): void;
  snapshot(now: number): HealthSnapshot;
  restore(snapshot: HealthSnapshot, now: number): void;
}

interface OutcomeRecord extends Outcomes {
  at: number;
}
interface UsageRecord {
  minuteStart: number;
  minute: WindowUsage;
  dayStart: number;
  day: WindowUsage;
}
interface Cooldown {
  until: number;
  reason: FailureKind;
}

/** Plain JSON, safe to store as is. */
export interface HealthSnapshot {
  version: 1;
  outcomes: Record<string, OutcomeRecord>;
  latency: Record<string, Latency>;
  usage: Record<string, UsageRecord>;
  cooldowns: Record<string, Cooldown>;
}

const fade = (record: OutcomeRecord, now: number): Outcomes => {
  const factor = 0.5 ** (Math.max(0, now - record.at) / OUTCOME_HALF_LIFE_MS);
  return { successes: record.successes * factor, failures: record.failures * factor };
};
const smooth = (previous: number | undefined, sample: number): number =>
  previous === undefined ? sample : previous + LATENCY_SMOOTHING * (sample - previous);
const positive = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0;
const empty = (): WindowUsage => ({ requests: 0, tokens: 0 });

export class MemoryHealthStore implements HealthStore {
  private outcomeRecords = new Map<string, OutcomeRecord>();
  private latencyRecords = new Map<string, Latency>();
  private usageRecords = new Map<string, UsageRecord>();
  private cooldowns = new Map<string, Cooldown>();

  outcomes(route: RouteRef, now: number): Outcomes {
    const record = this.outcomeRecords.get(routeKey(route));
    return record ? fade(record, now) : { successes: 0, failures: 0 };
  }

  latency(route: RouteRef): Latency {
    return { ...this.latencyRecords.get(routeKey(route)) };
  }

  usage(route: RouteRef, now: number): Usage {
    const id = routeKey(route);
    if (!this.usageRecords.has(id)) return { minute: empty(), day: empty() };
    const record = this.rolled(id, now);
    return { minute: { ...record.minute }, day: { ...record.day } };
  }

  availableAt(route: RouteRef, now: number): number {
    const own = this.cooldowns.get(routeKey(route));
    const shared = this.cooldowns.get(keyWide(route.keyId));
    const until = Math.max(own?.until ?? 0, shared?.until ?? 0);
    return until > now ? until : 0;
  }

  recordRequest(route: RouteRef, inputTokens: number, now: number): void {
    const record = this.rolled(routeKey(route), now);
    for (const window of [record.minute, record.day]) {
      window.requests += 1;
      window.tokens += Math.max(0, inputTokens);
    }
  }

  recordSuccess(route: RouteRef, sample: SuccessSample, now: number): void {
    const id = routeKey(route);
    this.addOutcome(id, 1, 0, now);
    const latency = this.latencyRecords.get(id) ?? {};
    if (positive(sample.ttftMs)) latency.ttftMs = smooth(latency.ttftMs, sample.ttftMs);
    if (positive(sample.tokensPerSecond))
      latency.tokensPerSecond = smooth(latency.tokensPerSecond, sample.tokensPerSecond);
    this.latencyRecords.set(id, latency);
    if (positive(sample.outputTokens)) {
      const usage = this.rolled(id, now);
      usage.minute.tokens += sample.outputTokens;
      usage.day.tokens += sample.outputTokens;
    }
    this.cooldowns.delete(id);
  }

  recordFailure(route: RouteRef, kind: FailureKind, now: number, retryAfterMs?: number): void {
    const policy = FAILURE_POLICY[kind];
    const id = routeKey(route);
    if (policy.counts) this.addOutcome(id, 0, 1, now);
    if (policy.scope === 'none') return;
    const wait = retryAfterMs !== undefined && retryAfterMs >= 0 ? retryAfterMs : policy.waitMs;
    const target = policy.scope === 'key' ? keyWide(route.keyId) : id;
    const until = now + Math.min(wait, MAX_COOLDOWN_MS);
    const current = this.cooldowns.get(target);
    if (!current || current.until < until) this.cooldowns.set(target, { until, reason: kind });
  }

  snapshot(now: number): HealthSnapshot {
    const outcomes: Record<string, OutcomeRecord> = {};
    for (const [id, record] of this.outcomeRecords) outcomes[id] = { ...fade(record, now), at: now };
    const cooldowns: Record<string, Cooldown> = {};
    for (const [id, cooldown] of this.cooldowns) if (cooldown.until > now) cooldowns[id] = { ...cooldown };
    const usage: Record<string, UsageRecord> = {};
    for (const id of this.usageRecords.keys()) usage[id] = structuredClone(this.rolled(id, now));
    return {
      version: 1,
      outcomes,
      latency: Object.fromEntries([...this.latencyRecords].map(([id, l]) => [id, { ...l }])),
      usage,
      cooldowns,
    };
  }

  restore(snapshot: HealthSnapshot, now: number): void {
    if (snapshot.version !== 1)
      throw new Error(`Unsupported health snapshot version ${String(snapshot.version)}`);
    this.outcomeRecords = new Map(Object.entries(snapshot.outcomes).map(([id, r]) => [id, { ...r }]));
    this.latencyRecords = new Map(Object.entries(snapshot.latency).map(([id, l]) => [id, { ...l }]));
    this.usageRecords = new Map(Object.entries(snapshot.usage).map(([id, u]) => [id, structuredClone(u)]));
    this.cooldowns = new Map(
      Object.entries(snapshot.cooldowns)
        .filter(([, c]) => c.until > now)
        .map(([id, c]) => [id, { ...c }]),
    );
  }

  private addOutcome(id: string, successes: number, failures: number, now: number): void {
    const previous = this.outcomeRecords.get(id);
    const base = previous ? fade(previous, now) : { successes: 0, failures: 0 };
    this.outcomeRecords.set(id, {
      successes: base.successes + successes,
      failures: base.failures + failures,
      at: now,
    });
  }

  /** The usage record for `id`, with windows that ended reset (minutes from the epoch, days in UTC). */
  private rolled(id: string, now: number): UsageRecord {
    const minuteStart = now - (now % MINUTE);
    const dayStart = now - (now % DAY);
    let record = this.usageRecords.get(id);
    if (!record) {
      record = { minuteStart, minute: empty(), dayStart, day: empty() };
      this.usageRecords.set(id, record);
    }
    if (record.minuteStart !== minuteStart) {
      record.minuteStart = minuteStart;
      record.minute = empty();
    }
    if (record.dayStart !== dayStart) {
      record.dayStart = dayStart;
      record.day = empty();
    }
    return record;
  }
}
