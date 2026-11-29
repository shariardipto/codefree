// SPDX-License-Identifier: Apache-2.0
// Sync in the web app (doc/05-accounts-sync.md, live updates): no socket. It pulls on load, on focus at most once
// every 5 minutes, when the browser comes back online, and pushes local changes (the outbox) after a short pause.
// Records stay encrypted in IndexedDB whether or not the server can be reached.
import {
  HttpSyncTransport,
  IndexedDbSyncStore,
  PullResponse,
  SyncEngine,
  type SyncStatus,
  type SyncTransport,
} from '@codefree/sync';
import { clientIdb } from './store.js';

export const FOCUS_PULL_INTERVAL_MS = 5 * 60 * 1000;
/** How long bootstrap's page of changes may stand in for the first pull. */
export const PRIMED_MAX_AGE_MS = 60 * 1000;

/** Bootstrap's page of changes, kept to answer the engine's first pull. */
export interface PrimedPull {
  since: number;
  changes: unknown;
  at: number;
}

/** Answers the first pull from bootstrap when it asks for the same `since` and the page is fresh. */
function primedTransport(http: HttpSyncTransport, primed: PrimedPull | undefined): SyncTransport {
  let first = primed;
  return {
    pull(since) {
      const page = first;
      first = undefined;
      if (page && page.since === since && Date.now() - page.at < PRIMED_MAX_AGE_MS) {
        const parsed = PullResponse.safeParse(page.changes);
        if (parsed.success) return Promise.resolve(parsed.data);
      }
      return http.pull(since);
    },
    push: (items) => http.push(items),
  };
}

/** The revision this browser has synced to (0 when it has nothing). */
export async function syncedRev(): Promise<number> {
  return new IndexedDbSyncStore(await clientIdb()).lastRev();
}

export interface WebSync {
  engine: SyncEngine;
  store: IndexedDbSyncStore;
  /** A local change went into the outbox. */
  changed(): void;
  stop(): void;
}

export async function startSync(
  onStatus: (status: SyncStatus) => void,
  primed?: PrimedPull,
): Promise<WebSync> {
  const store = new IndexedDbSyncStore(await clientIdb());
  const engine = new SyncEngine({
    store,
    transport: primedTransport(new HttpSyncTransport({ baseUrl: location.origin }), primed),
    onStatus,
  });
  let lastPull = Date.now();
  const pull = () => {
    lastPull = Date.now();
    void engine.sync();
  };
  const onFocus = () => {
    if (Date.now() - lastPull >= FOCUS_PULL_INTERVAL_MS) pull();
  };
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', pull);
  pull();
  return {
    engine,
    store,
    changed: () => engine.localChanged(),
    stop() {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', pull);
      engine.stop('signed out');
    },
  };
}
