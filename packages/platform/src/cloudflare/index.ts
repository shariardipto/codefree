// SPDX-License-Identifier: Apache-2.0
// Cloudflare implementations (doc/12-repo.md, platform interfaces): the rate limiter over the Workers binding.
import type { RateLimiter, RateLimitResult } from '../index.js';

export { systemClock as cloudflareClock, webRandom as cloudflareRandom } from '../index.js';

/** The Workers rate-limit binding (wrangler `ratelimits`). */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * RateLimiter over a Workers rate-limit binding. The binding's limit and period are fixed in the Wrangler config, so
 * the `limit` and `windowSeconds` passed to hit() must match it; the caller's config test checks that. Counts are
 * per Cloudflare location and approximate, which suits burst protection, not exact quotas (Q4, doc/15).
 */
export class BindingRateLimiter implements RateLimiter {
  constructor(private readonly binding: RateLimitBinding) {}

  async hit(key: string, _limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const { success } = await this.binding.limit({ key });
    // The binding doesn't report what is left, so `remaining` is unknown (-1) when allowed.
    return success
      ? { allowed: true, remaining: -1, retryAfterSeconds: 0 }
      : { allowed: false, remaining: 0, retryAfterSeconds: windowSeconds };
  }
}
