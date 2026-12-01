// SPDX-License-Identifier: Apache-2.0
// Contract suites every implementation must pass.
import { describe, expect, it } from 'vitest';
import type { RateLimiter } from '../index.js';

interface ClockControl {
  advance(ms: number): void;
}

export function rateLimiterContract(name: string, make: () => { limiter: RateLimiter; clock: ClockControl }) {
  describe(`RateLimiter contract: ${name}`, () => {
    it('allows up to the limit, then denies with a retry hint', async () => {
      const { limiter } = make();
      const results = [];
      for (let i = 0; i < 4; i++) results.push(await limiter.hit('u1', 3, 60));
      expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
      expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
      expect(results[3]?.retryAfterSeconds).toBeGreaterThan(0);
      expect(results[3]?.retryAfterSeconds).toBeLessThanOrEqual(60);
    });

    it('keeps keys independent', async () => {
      const { limiter } = make();
      await limiter.hit('a', 1, 60);
      expect((await limiter.hit('a', 1, 60)).allowed).toBe(false);
      expect((await limiter.hit('b', 1, 60)).allowed).toBe(true);
    });

    it('resets when the window passes', async () => {
      const { limiter, clock } = make();
      await limiter.hit('k', 1, 60);
      expect((await limiter.hit('k', 1, 60)).allowed).toBe(false);
      clock.advance(60_000);
      expect((await limiter.hit('k', 1, 60)).allowed).toBe(true);
    });
  });
}
