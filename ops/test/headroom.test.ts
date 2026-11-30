// SPDX-License-Identifier: Apache-2.0
// Gate D4 (doc/11-roadmap.md; ADR-036): at least 30% headroom on every daily free limit at the target user count.
import { describe, expect, it } from 'vitest';
import { headroom, PER_USER, TARGET_DAILY_USERS } from '../monitor/headroom.js';
import { ALERT_AT, FREE_LIMITS } from '../monitor/quota.js';

describe('free-limit headroom', () => {
  it('keeps at least 30% headroom on every daily free limit at 4,600 daily users', () => {
    expect(TARGET_DAILY_USERS).toBe(4_600);
    const rows = headroom();
    expect(rows.map((r) => r.metric).sort()).toEqual(Object.keys(FREE_LIMITS).sort());
    for (const row of rows)
      expect(row.share, `${row.metric}: ${Math.round(row.share * 100)}%`).toBeLessThanOrEqual(0.7);
  });

  it('draws the line where quota-watch alerts', () => {
    expect(ALERT_AT).toBe(0.7);
    expect(headroom().every((r) => r.ok)).toBe(true);
  });

  it('plans with the request budget the simulated days are held to', () => {
    expect(PER_USER).toMatchObject({ workerRequests: 15, durableObjectRequests: 5, d1RowsRead: 100 });
  });

  it('would not hold at the old 6,600 daily users', () => {
    expect(
      headroom(6_600)
        .filter((r) => !r.ok)
        .map((r) => r.metric),
    ).toEqual(['workerRequests', 'd1RowsWritten', 'd1StorageBytes']);
  });
});
