// SPDX-License-Identifier: Apache-2.0
// Sync in the web app (doc/05-accounts-sync.md, live updates): no socket. It pulls on load, on focus at most once
// every 5 minutes, when the browser comes back online, and pushes local changes (the outbox) after a short pause.
// Records stay encrypted in IndexedDB whether or not the server can be reached.
import {
  HttpSyncTransport,
  IndexedDbSyncStore,
  type PrimedPull,
  primeFirstPull,
  SyncEngine,
  type SyncStatus,
} from '@codefree/sync';
import { clientIdb } from './store.js';

export const FOCUS_PULL_INTERVAL_MS = 5 * 60 * 1000;
export type { PrimedPull };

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
    transport: primeFirstPull(new HttpSyncTransport({ baseUrl: location.origin }), primed),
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
