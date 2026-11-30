// SPDX-License-Identifier: Apache-2.0
// A start costs one hosted request (R9; doc/09-hosting.md, request budget): bootstrap already returns the first
// page of changes, so the engine's first pull is answered from it when it asks for the same `since` and the page is
// still fresh. Every later pull goes to the server.
import { PullResponse } from '../wire.js';
import type { SyncTransport } from './engine.js';

/** Bootstrap's page of changes, kept to answer the engine's first pull. */
export interface PrimedPull {
  since: number;
  changes: unknown;
  at: number;
}

/** How long bootstrap's page may stand in for the first pull. */
export const PRIMED_MAX_AGE_MS = 60 * 1000;

export function primeFirstPull(
  transport: SyncTransport,
  primed: PrimedPull | undefined,
  now: () => number = Date.now,
): SyncTransport {
  let first = primed;
  return {
    pull(since) {
      const page = first;
      first = undefined;
      if (page && page.since === since && now() - page.at < PRIMED_MAX_AGE_MS) {
        const parsed = PullResponse.safeParse(page.changes);
        if (parsed.success) return Promise.resolve(parsed.data);
      }
      return transport.pull(since);
    },
    push: (items) => transport.push(items),
  };
}
