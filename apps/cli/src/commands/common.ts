// SPDX-License-Identifier: Apache-2.0
// What commands share: output in text or --json, the signed-in session, and a quiet sync after local changes.
import { HttpSyncTransport, SqliteSyncStore, SyncEngine, type SyncStatus } from '@codefree/sync';
import { ApiClient, resolveServer } from '../api.js';
import { has, type ParsedArgs } from '../args.js';
import { signInRequired } from '../errors.js';
import { rebuildProjection } from '../items.js';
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

/** One sync run: pull, push, then rebuild the projection if the vault is unlocked. Never throws for sync failures. */
export async function runSync(ctx: Ctx): Promise<SyncOutcome> {
  const { services } = ctx;
  const token = await sessionToken(services);
  if (!token) throw signInRequired();
  const db = await services.db();
  const store = new SqliteSyncStore(db);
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
  return {
    status: finalStatus,
    rev: await store.lastRev(),
    pending: (await store.pending(1_000)).length,
    unreadable,
  };
}

/** After a local change: push it now if signed in; otherwise it waits in the outbox. */
export async function syncIfSignedIn(ctx: Ctx): Promise<SyncOutcome | undefined> {
  if (!(await sessionToken(ctx.services))) return undefined;
  const outcome = await runSync(ctx);
  if (outcome.status.state !== 'idle') {
    ctx.services.io.err('Saved locally; sync is paused, so it will be pushed later (`codefree sync`).');
  }
  return outcome;
}
