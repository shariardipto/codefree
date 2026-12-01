// SPDX-License-Identifier: Apache-2.0
// Free-limit headroom (doc/09-hosting.md, headroom; Gate D4; ADR-044): at the target of about 10,000 daily users,
// the planned use of each daily free limit must stay at or under 70%, the line quota-watch alerts at, which leaves
// 30% headroom. The plan is ADR-044's budget per active user, which the simulated days must average within
// (apps/api/test/budget.workerd.test.ts), and a planning figure for storage.
import { ALERT_AT, FREE_LIMITS, type Metric } from './quota.js';

/** doc/01-overview.md, G5. About 14,000 is the ceiling the Worker request limit allows at 7 requests a user. */
export const TARGET_DAILY_USERS = 10_000;

/** Planned use per active user per day (per account, for storage). */
export const PER_USER: Readonly<Record<Metric, number>> = {
  // ADR-044. Simulated days use 4 to 6, 5 on average.
  workerRequests: 7,
  // There is no Durable Object (ADR-040). quota-watch still watches the account's, which other projects may use.
  durableObjectRequests: 0,
  // ADR-044. Simulated days read 25 to 59, 40 on average.
  d1RowsRead: 60,
  // ADR-044: most days write a device's last-seen time and its usage upload (3 rows); a settings change adds 2, a key
  // 4. Simulated days write 2 to 8, 4.5 on average.
  d1RowsWritten: 5,
  // A typical account: its settings (8 KB at most), about 8 KB of usage, and its sign-in rows (ADR-044: one database
  // holds about 20,000 such accounts at 70%). Storage counts every account, not only the day's, so quota-watch
  // watches it too.
  d1StorageBytes: 16 * 1024,
};

export interface Headroom {
  metric: Metric;
  planned: number;
  limit: number;
  /** Planned use as a share of the free limit. */
  share: number;
  ok: boolean;
}

export function headroom(users = TARGET_DAILY_USERS): Headroom[] {
  return (Object.keys(FREE_LIMITS) as Metric[]).map((metric) => {
    const planned = PER_USER[metric] * users;
    const limit = FREE_LIMITS[metric];
    const share = planned / limit;
    return { metric, planned, limit, share, ok: share <= ALERT_AT };
  });
}
