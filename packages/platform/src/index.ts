// SPDX-License-Identifier: Apache-2.0
// @codefree/platform: runtime adapter interfaces (doc/12-repo.md, platform interfaces).
// This entry stays runtime-neutral. Implementations: ./cloudflare, ./node, ./testing (in-memory).

/** Wall clock in epoch milliseconds. Injected so tests can control time. */
export interface Clock {
  now(): number;
}

/** Cryptographically secure randomness. */
export interface Random {
  bytes(length: number): Uint8Array;
  uuid(): string;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Hits left in the current window after this one (0 when denied). */
  remaining: number;
  /** Seconds until the window resets; 0 when allowed. */
  retryAfterSeconds: number;
}

/** Fixed-window counter keyed by an opaque string (user id, IP hash, ...). */
export interface RateLimiter {
  hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

export interface ScheduledJob {
  name: string;
  /** Cron expression; must match a trigger in deploy/wrangler.jsonc. */
  cron: string;
  run(): Promise<void>;
}

export interface Scheduler {
  register(job: ScheduledJob): void;
}

/** Drizzle handle for the server schema plus the dialect it runs on (R7: SQLite only). */
export interface Database<TOrm = unknown> {
  readonly kind: 'd1' | 'sqlite';
  readonly orm: TOrm;
}

/** Everything the control plane needs from its runtime. Built once per request (Worker) or process (Node). */
export interface Platform<TOrm = unknown> {
  clock: Clock;
  random: Random;
  db: Database<TOrm>;
  rateLimiter: RateLimiter;
}

/** WebCrypto-backed Random; works in every runtime Codefree targets. */
export const webRandom: Random = {
  bytes(length) {
    const out = new Uint8Array(length);
    crypto.getRandomValues(out);
    return out;
  },
  uuid() {
    return crypto.randomUUID();
  },
};

export const systemClock: Clock = { now: () => Date.now() };

/** Fixed-window limiter in memory: exact within one process (Node), per isolate on Workers. */
export { MemoryRateLimiter } from './testing/index.js';
