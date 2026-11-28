// SPDX-License-Identifier: Apache-2.0
// In-memory implementations for tests and for the Node/Docker build where a single process is enough.
import type { Clock, RateLimiter, RateLimitResult, ScheduledJob, Scheduler } from '../index.js';

export class ManualClock implements Clock {
  constructor(private current = 0) {}
  now(): number {
    return this.current;
  }
  advance(ms: number): void {
    this.current += ms;
  }
  set(ms: number): void {
    this.current = ms;
  }
}

/** Fixed-window limiter. Windows align to multiples of `windowSeconds` since the epoch. */
export class MemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, { windowStart: number; count: number }>();

  constructor(private readonly clock: Clock) {}

  async hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const windowMs = windowSeconds * 1000;
    const now = this.clock.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const entry = this.windows.get(key);
    const current = entry && entry.windowStart === windowStart ? entry : { windowStart, count: 0 };
    if (current.count >= limit) {
      this.windows.set(key, current);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil((windowStart + windowMs - now) / 1000),
      };
    }
    current.count++;
    this.windows.set(key, current);
    return { allowed: true, remaining: limit - current.count, retryAfterSeconds: 0 };
  }
}

/** Runs jobs only when the test asks. */
export class ManualScheduler implements Scheduler {
  readonly jobs: ScheduledJob[] = [];
  register(job: ScheduledJob): void {
    if (this.jobs.some((j) => j.name === job.name)) throw new Error(`duplicate job: ${job.name}`);
    this.jobs.push(job);
  }
  async runAll(): Promise<void> {
    for (const job of this.jobs) await job.run();
  }
}

export { rateLimiterContract, socketRegistryContract } from './contracts.js';
