// SPDX-License-Identifier: Apache-2.0
// Request budget (doc/09-hosting.md, request budget; R9). Pending until the clients exist.
//
// How each check will work: run the real client code for one simulated day (ManualClock) against this Worker,
// count Worker requests, Durable Object requests and D1 rows read (from D1's result meta, hence workerd), and fail
// if a count passes its target. The day's events (starts, focus pulls, pushes, reconnects) come from doc/09's
// table; the task that builds each client fills in its user type. A new hosted call goes into doc/09's table and
// into this test in the same change.
import { describe, it } from 'vitest';

describe('request budget: one simulated day per active user (≤15 Worker requests, ≤5 DO requests, ≤20 D1 rows)', () => {
  it.todo('web only (P1-12, P1-13)');
  it.todo('CLI plus web (P1-04, P1-08, P1-12)');
  it.todo('CLI plus VS Code (P1-08; the extension lands in Phase 2)');
  it.todo('no polling: an idle client makes no hosted calls for an hour (P1-04)');
  it.todo('errors: clients back off and honor Retry-After (P1-04)');
});
