// SPDX-License-Identifier: Apache-2.0
// Live sync for a running gateway (doc/05-accounts-sync.md, live updates; doc/02-architecture.md, F5): one socket
// to the account's live hub. When another device pushes, the hub sends {"t":"rev"}; the gateway pulls, rebuilds the
// readable tables and reloads its routes, so a key added elsewhere works here within seconds. Every (re)open syncs
// once, so nothing pushed while the socket was down is missed. No timers: protocol pings keep the socket alive.
import { HttpSyncTransport, LiveClient, type LiveSocket, SqliteSyncStore, SyncEngine } from '@codefree/sync';
import { rebuildProjection } from './items.js';
import { getMeta } from './local.js';
import type { Services } from './services.js';
import { loadItemKeys } from './vault.js';

export interface LiveSync {
  stop(): void;
}

/** The live socket's address for an API origin. */
export const liveUrl = (server: string) => `${server.replace(/^http/, 'ws')}/api/v1/sync/live`;

/**
 * Starts live sync when this install is signed in (and not halfway through a sign-in merge). `changed` runs after
 * every sync that brought the readable tables up to date.
 */
export async function startLiveSync(
  services: Services,
  server: string,
  changed: () => Promise<void>,
): Promise<LiveSync | undefined> {
  const token = await services.secrets.get('session');
  const openSocket = services.openSocket;
  if (!token || !openSocket) return undefined;
  const db = await services.db();
  if ((await getMeta(db, 'mode')) === 'local') return undefined;

  let running = false;
  const refresh = async () => {
    const keys = await loadItemKeys(services);
    if (keys) await rebuildProjection(db, keys);
    await changed();
  };
  const engine = new SyncEngine({
    store: new SqliteSyncStore(db),
    transport: new HttpSyncTransport({ baseUrl: server, token: () => token, fetch: services.fetch }),
    onStatus: (status) => {
      if (status.state === 'syncing') running = true;
      else if (status.state === 'idle' && running) {
        running = false;
        void refresh().catch(() => {});
      }
    },
  });
  const live = new LiveClient({
    connect: (): LiveSocket => openSocket(liveUrl(server), { authorization: `Bearer ${token}` }),
    onMessage: (text) => void engine.live(text),
    onOpen: () => void engine.sync(),
  });
  live.start();
  return {
    stop() {
      live.stop();
      engine.stop('gateway stopped');
    },
  };
}
