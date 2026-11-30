// SPDX-License-Identifier: Apache-2.0
// Free-limit headroom (doc/09-hosting.md, headroom; Gate D4; ADR-036): at the target of about 4,600 daily users,
// the planned use of each daily free limit must stay at or under 70%, the line quota-watch alerts at, which leaves
// 30% headroom. The plan is the request budget per active user, which the budget test holds every simulated day to
// (apps/api/test/budget.workerd.test.ts), and two planning figures: D1 writes and storage.
import { ALERT_AT, FREE_LIMITS, type Metric } from './quota.js';

/** doc/01-overview.md, G5. About 6,600 is the ceiling the Worker request limit allows at 15 requests a user. */
export const TARGET_DAILY_USERS = 4_600;

/** Planned use per active user per day (per account, for storage). */
export const PER_USER: Readonly<Record<Metric, number>> = {
  // The request budget (doc/09). Simulated days use 8 to 12.
  workerRequests: 15,
  // The request budget. Simulated days use 3 to 4.
  durableObjectRequests: 5,
  // ADR-026. Simulated days read 70 to 82.
  d1RowsRead: 100,
  // ADR-036: about 4 item changes a day on average, at 3 rows each (the row and two index entries). The simulated web
  // day, with 6 changes, writes 25: a heavy day, above the average.
  d1RowsWritten: 15,
  // A typical account's items and rows. The quota caps one at 256 KB. Storage counts every account, not only the
  // day's, so quota-watch watches it too.
  d1StorageBytes: 64 * 1024,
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
