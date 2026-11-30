// SPDX-License-Identifier: Apache-2.0
// What commands share: output in text or --json, the signed-in session, and a quiet sync after local changes.
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import {
  HttpSyncTransport,
  SqliteSyncStore,
  SyncEngine,
  type SyncStatus,
  type SyncStore,
} from '@codefree/sync';
import { ApiClient, resolveServer } from '../api.js';
import { has, type ParsedArgs } from '../args.js';
import { CliError, ExitCode, signInRequired } from '../errors.js';
import { reloadGateway } from '../gateway-reload.js';
import { rebuildProjection, removeRecords } from '../items.js';
import { getMeta } from '../local.js';
import type { Services } from '../services.js';
import { loadItemKeys } from '../vault.js';

export interface Ctx {
  services: Services;
  args: ParsedArgs;
}

/** Prints `data` as JSON with --json, otherwise the human text. */
export function emit(ctx: Ctx, data: unknown, human: () => string): void {
  ctx.services.io.out(has(ctx.args, 'json') ? JSON.stringify(data) : human());
}

export async function sessionToken(services: Services): Promise<string | undefined> {
  return services.secrets.get('session');
}

export async function authedApi(ctx: Ctx): Promise<ApiClient> {
  const token = await sessionToken(ctx.services);
  if (!token) throw signInRequired();
  return new ApiClient(await resolveServer(ctx.services, ctx.args), ctx.services, token);
}

export interface SyncOutcome {
  status: SyncStatus;
  rev: number;
  pending: number;
  unreadable: number;
}

/**
 * The store as a merge's sync sees it (doc/05, local mode): records still under the local master key are
 * never pushed, and a server reset doesn't take them with it.
 */
function keepingLocal(db: ClientDb, store: SqliteSyncStore, local: ReadonlySet<string>): SyncStore {
  return {
    lastRev: () => store.lastRev(),
    setLastRev: (rev) => store.setLastRev(rev),
    get: (itemId) => store.get(itemId),
    put: (record, pending) => store.put(record, pending),
    async pending(limit) {
      const rows = await store.pending(limit + local.size);
      return rows.filter((r) => !local.has(r.item_id)).slice(0, limit);
    },
    async clear() {
      const rows = await db.select({ id: c.syncRecord.itemId }).from(c.syncRecord);
      await removeRecords(
        db,
        rows.map((r) => r.id).filter((id) => !local.has(id)),
      );
    },
    markAllPending: () => store.markAllPending(),
  };
}

export const mergePending = () =>
  new CliError(
    "Signing in isn't finished: run `codefree login` to merge this machine's local setup.",
    ExitCode.authRequired,
    'merge_pending',
  );

/**
 * One sync run: pull, push, then rebuild the projection if the vault is unlocked. Never throws for sync failures.
 * `local` is for the sign-in merge only: the ids of records still under the local master key.
 */
export async function runSync(ctx: Ctx, local?: ReadonlySet<string>): Promise<SyncOutcome> {
  const { services } = ctx;
  const token = await sessionToken(services);
  if (!token) throw signInRequired();
  const db = await services.db();
  if (!local && (await getMeta(db, 'mode')) === 'local') throw mergePending();
  const disk = new SqliteSyncStore(db);
  const store = local ? keepingLocal(db, disk, local) : disk;
  const last: { status: SyncStatus } = { status: { state: 'idle' } };
  const engine = new SyncEngine({
    store,
    transport: new HttpSyncTransport({
      baseUrl: await resolveServer(services, ctx.args),
      token: () => token,
      fetch: services.fetch,
    }),
    onStatus: (s) => {
      last.status = s;
    },
  });
  await engine.sync();
  const finalStatus = last.status; // read before stop(), which reports its own 'stopped' status
  engine.stop('done'); // one run: no retry timers left behind
  const keys = await loadItemKeys(services);
  const { unreadable } = keys ? await rebuildProjection(db, keys) : { unreadable: 0 };
  // A gateway running here is the same device, so no live ping reaches it: tell it directly.
  await reloadGateway(services);
  return {
    status: finalStatus,
    rev: await store.lastRev(),
    pending: (await store.pending(1_000)).length,
    unreadable,
  };
}

/** After a local change: push it now if signed in; otherwise it waits in the outbox. */
export async function syncIfSignedIn(ctx: Ctx): Promise<SyncOutcome | undefined> {
  if (!(await sessionToken(ctx.services))) {
    await reloadGateway(ctx.services);
    return undefined;
  }
  const outcome = await runSync(ctx);
  if (outcome.status.state !== 'idle') {
    ctx.services.io.err('Saved locally; sync is paused, so it will be pushed later (`codefree sync`).');
  }
  return outcome;
}
