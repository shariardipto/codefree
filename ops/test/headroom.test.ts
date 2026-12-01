// SPDX-License-Identifier: Apache-2.0
// Gate D4 (doc/11-roadmap.md; ADR-044): at least 30% headroom on every daily free limit at the target user count.
import { describe, expect, it } from 'vitest';
import { headroom, PER_USER, TARGET_DAILY_USERS } from '../monitor/headroom.js';
import { ALERT_AT, FREE_LIMITS } from '../monitor/quota.js';

describe('free-limit headroom', () => {
  it('keeps at least 30% headroom on every daily free limit at 10,000 daily users', () => {
    expect(TARGET_DAILY_USERS).toBe(10_000);
    const rows = headroom();
    expect(rows.map((r) => r.metric).sort()).toEqual(Object.keys(FREE_LIMITS).sort());
    for (const row of rows)
      expect(row.share, `${row.metric}: ${Math.round(row.share * 100)}%`).toBeLessThanOrEqual(0.7);
  });

  it('draws the line where quota-watch alerts', () => {
    expect(ALERT_AT).toBe(0.7);
    expect(headroom().every((r) => r.ok)).toBe(true);
  });

  it('plans with ADR-044’s budget, which the simulated days average within, and no Durable Object', () => {
    expect(PER_USER).toMatchObject({
      workerRequests: 7,
      d1RowsRead: 60,
      d1RowsWritten: 5,
      durableObjectRequests: 0,
    });
  });

  it('runs out of Worker requests first, past about 14,000 daily users', () => {
    expect(
      headroom(14_000)
        .filter((r) => !r.ok)
        .map((r) => r.metric),
    ).toEqual(['workerRequests']);
    expect(headroom(15_000).find((r) => r.metric === 'workerRequests')?.share).toBeGreaterThan(1);
  });
});
