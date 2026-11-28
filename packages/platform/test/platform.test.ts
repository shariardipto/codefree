// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { webRandom } from '../src/index.js';
import {
  ManualClock,
  ManualScheduler,
  MemoryRateLimiter,
  rateLimiterContract,
  socketRegistryContract,
} from '../src/testing/index.js';

rateLimiterContract('memory', () => {
  const clock = new ManualClock(1_700_000_000_000);
  return { limiter: new MemoryRateLimiter(clock), clock };
});

socketRegistryContract();

describe('webRandom', () => {
  it('returns fresh random bytes and v4 UUIDs', () => {
    const a = webRandom.bytes(32);
    const b = webRandom.bytes(32);
    expect(a).toHaveLength(32);
    expect(a).not.toEqual(b);
    expect(webRandom.uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('ManualScheduler', () => {
  it('runs registered jobs and rejects duplicates', async () => {
    const s = new ManualScheduler();
    let runs = 0;
    s.register({
      name: 'purge',
      cron: '17 3 * * *',
      run: async () => {
        runs++;
      },
    });
    expect(() => s.register({ name: 'purge', cron: '* * * * *', run: async () => {} })).toThrow();
    await s.runAll();
    expect(runs).toBe(1);
  });
});
