// SPDX-License-Identifier: Apache-2.0
// The conflict rule (doc/05-accounts-sync.md, conflicts), shared by the server and every client so they always agree.

export interface Versioned {
  updated_at: number;
  device_id: string;
}

/** Last write wins by `updated_at`; a tie goes to the higher `device_id`. */
export function newerThan(a: Versioned, b: Versioned): boolean {
  return a.updated_at > b.updated_at || (a.updated_at === b.updated_at && a.device_id > b.device_id);
}
