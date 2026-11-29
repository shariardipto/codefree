// SPDX-License-Identifier: Apache-2.0
// login, logout, whoami, unlock, lock (doc/05-accounts-sync.md; doc/06-crypto.md, unlock).
import {
  CryptoError,
  toBase64Url,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type VaultRecord,
} from '@codefree/crypto';
import { clientSchema as c } from '@codefree/db/client';
import { SqliteSyncStore } from '@codefree/sync';
import { ApiClient, CLI_CLIENT_ID, resolveServer } from '../api.js';
import { flag, has } from '../args.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { ask } from '../io.js';
import { type ItemKind, rebuildProjection, removeRecords, writeItem } from '../items.js';
import { deleteMeta, getMeta, localDeviceId, setMeta } from '../local.js';
import {
  type Conflict,
  countWrites,
  describeCounts,
  type Item,
  type MergeCounts,
  mergeWrites,
  planMerge,
  readItems,
  readLocalItems,
} from '../merge.js';
import { loadItemKeys, loadLocalKeys, loadVaultKeys } from '../vault.js';
import { authedApi, type Ctx, emit, runSync, sessionToken, syncIfSignedIn } from './common.js';

interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
}

interface Bootstrap {
  account: { id: string; email: string; name: string };
  device: { id: string; kind: string; name: string } | null;
  vault: { key_version: number } | null;
  devices: { count: number; recent: Array<{ name: string; kind: string }> };
}

async function bootstrap(ctx: Ctx): Promise<Bootstrap> {
  return (await (await authedApi(ctx)).call<Bootstrap>('/api/v1/bootstrap')).body;
}

/** RFC 8628: show the code, then poll until the browser approves, denies or the code expires. */
async function deviceGrant(ctx: Ctx, api: ApiClient): Promise<string> {
  const { io, clock } = ctx.services;
  const { body: code } = await api.call<DeviceCode>('/api/auth/device/code', {
    body: { client_id: CLI_CLIENT_ID },
  });
  const url = code.verification_uri_complete ?? code.verification_uri;
  io.err(`To sign in, open ${url}\nand confirm the code ${code.user_code}. Waiting…`);
  if (io.interactive) await io.openUrl?.(url).catch(() => {});
  let interval = code.interval * 1000;
  const deadline = clock.now() + code.expires_in * 1000;
  const name = flag(ctx.args, 'name');
  while (clock.now() < deadline) {
    await clock.sleep(interval);
    const res = await api.call<{ access_token?: string; error?: string }>(
      '/api/auth/device/token',
      {
        body: {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: code.device_code,
          client_id: CLI_CLIENT_ID,
        },
        ...(name ? { headers: { 'x-codefree-device-name': name } } : {}),
      },
      [400, 403],
    );
    if (res.body.access_token) return res.body.access_token;
    switch (res.body.error) {
      case 'authorization_pending':
        continue;
      case 'slow_down':
        interval += 5_000;
        continue;
      case 'access_denied':
        throw new CliError('Sign-in was denied in the browser.', ExitCode.error, 'access_denied');
      case 'expired_token':
        break;
      default: {
        const message = (res.body as { message?: string }).message ?? res.body.error ?? `HTTP ${res.status}`;
        throw new CliError(message, ExitCode.error, res.body.error ?? 'login_failed');
      }
    }
    break;
  }
  throw new CliError('The sign-in code expired. Run `codefree login` again.', ExitCode.error, 'expired');
}

/** Unlocks the vault with the passphrase (or the recovery key) and keeps the key in the keychain. */
async function unlockVault(ctx: Ctx, record: VaultRecord, userId: string): Promise<void> {
  const { io, env, secrets } = ctx.services;
  const recovery = has(ctx.args, 'recovery-key');
  const secret = has(ctx.args, 'passphrase-stdin')
    ? (await io.readStdin()).replace(/\r?\n$/, '')
    : !recovery && env.CODEFREE_PASSPHRASE
      ? env.CODEFREE_PASSPHRASE
      : await ask(
          io,
          recovery ? 'Recovery key: ' : 'Vault passphrase: ',
          'use --passphrase-stdin or CODEFREE_PASSPHRASE',
          true,
        );
  let raw: Uint8Array;
  try {
    raw = recovery
      ? await unlockWithRecoveryKey(record, userId, secret)
      : await unlockWithPassphrase(record, userId, secret);
  } catch (error) {
    if (error instanceof CryptoError) {
      throw new CliError(
        recovery ? 'That recovery key is wrong.' : 'Wrong passphrase.',
        ExitCode.error,
        'wrong_secret',
      );
    }
    throw error;
  }
  await secrets.set('vault-key', toBase64Url(raw));
  const db = await ctx.services.db();
  await setMeta(db, 'vault_key_version', record.key_version);
  const keys = await loadVaultKeys(ctx.services);
  if (keys) await rebuildProjection(db, keys);
}

async function fetchVault(ctx: Ctx): Promise<VaultRecord | undefined> {
  const res = await (await authedApi(ctx)).call<VaultRecord>('/api/v1/vault', {}, [404]);
  return res.status === 404 ? undefined : res.body;
}

/** Before the browser step: a merge needs the vault unlocked, and outside a terminal it needs --merge. */
function checkCanMerge(ctx: Ctx, count: number): void {
  const { io, env } = ctx.services;
  const prefer = flag(ctx.args, 'prefer');
  if (prefer !== undefined && prefer !== 'local' && prefer !== 'server')
    throw usageError('--prefer takes local or server.');
  const items = `${count} item${count === 1 ? '' : 's'}`;
  if (has(ctx.args, 'no-unlock'))
    throw usageError(
      `This machine has ${items} from local mode to merge, which needs the vault: drop --no-unlock.`,
    );
  if (!io.interactive && !has(ctx.args, 'passphrase-stdin') && !env.CODEFREE_PASSPHRASE)
    throw usageError(
      `This machine has ${items} from local mode to merge, which needs the vault passphrase: use --passphrase-stdin or CODEFREE_PASSPHRASE.`,
    );
  if (!io.interactive && !has(ctx.args, 'merge'))
    throw new CliError(
      `This machine has ${items} from local mode. Run \`codefree login --merge\` to upload them to your account.`,
      ExitCode.usage,
      'merge_required',
    );
}

const noVault = () =>
  new CliError(
    "This account has no vault yet. Set a passphrase in the web app, then run `codefree login` again. This machine's local setup is unchanged.",
    ExitCode.error,
    'no_vault',
  );

/**
 * The first sign-in after local mode (doc/05, local mode). Local items are read in memory and kept out of every
 * push; the account is synced; then the chosen items are re-encrypted under the vault key and pushed.
 */
async function mergeLocal(
  ctx: Ctx,
  me: Bootstrap,
  local: Item[],
): Promise<MergeCounts & { already: number }> {
  const { services } = ctx;
  const { io } = services;
  if (!me.vault) throw noVault();
  const db = await services.db();
  const store = new SqliteSyncStore(db);
  const localIds = new Set(local.map((i) => i.itemId));

  const previousUser = await getMeta<string>(db, 'user_id');
  if (previousUser && previousUser !== me.account.id) {
    // Another account's records can't be read with this vault: drop them, and keep this machine's own.
    const rows = await db.select({ id: c.syncRecord.itemId }).from(c.syncRecord);
    await removeRecords(
      db,
      rows.map((r) => r.id).filter((id) => !localIds.has(id)),
    );
    await store.setLastRev(0);
    await services.secrets.delete('vault-key');
  }
  await setMeta(db, 'user_id', me.account.id);
  await setMeta(db, 'email', me.account.email);
  if (me.device) await setMeta(db, 'device_id', me.device.id);

  const record = await fetchVault(ctx);
  if (!record) throw noVault();
  await unlockVault(ctx, record, me.account.id);
  const keys = await loadVaultKeys(services);
  if (!keys) throw new CliError('The vault key is missing after unlock.', ExitCode.error, 'locked');

  const pulled = await runSync(ctx, localIds);
  if (pulled.status.state !== 'idle')
    throw new CliError(
      "Couldn't sync with your account, so nothing was merged. Run `codefree login` again later; this machine's local setup is unchanged.",
      ExitCode.quotaOrPaused,
      'sync_paused',
    );

  const plan = planMerge(local, await readItems(db, keys, { except: localIds }));
  const prefer = flag(ctx.args, 'prefer');
  const keepLocal = new Set<Conflict>();
  for (const conflict of plan.conflicts) {
    const what = conflict.kind === 'profile' ? `Profile codefree/${conflict.name}` : `Alias ${conflict.name}`;
    const answer =
      prefer ??
      (io.interactive
        ? await ask(io, `${what} is different here and in your account. Keep (s)erver or (l)ocal? [s] `, '')
        : 'server');
    if (/^l/i.test(answer)) keepLocal.add(conflict);
  }
  const writes = mergeWrites(plan, (conflict) => keepLocal.has(conflict));
  const counts = countWrites(writes);

  if (writes.length > 0 && !has(ctx.args, 'merge')) {
    const answer = await ask(
      io,
      `Upload ${describeCounts(counts)} from this machine to ${me.account.email}? [Y/n] `,
      'use --merge',
    );
    if (/^n/i.test(answer))
      throw new CliError(
        "Sign-in cancelled. Nothing was uploaded, and this machine's local setup is unchanged.",
        ExitCode.error,
        'merge_declined',
      );
  }

  const deviceId = await localDeviceId(db);
  const now = services.clock.now();
  const order: ItemKind[] = ['connection', 'credential', 'profile', 'alias'];
  const written = new Set<string>();
  for (const item of [...writes].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
    await writeItem(db, keys, deviceId, item.kind, item.data as never, { itemId: item.itemId, now });
    written.add(item.itemId);
  }
  await removeRecords(
    db,
    [...localIds].filter((id) => !written.has(id)),
  );
  await deleteMeta(db, 'mode');
  await syncIfSignedIn(ctx);
  return { ...counts, already: plan.same + plan.conflicts.length - keepLocal.size };
}

/** A merge that didn't finish: sign out again and show this machine's local items, as before. */
async function backToLocalMode(ctx: Ctx): Promise<void> {
  const { services } = ctx;
  const token = await sessionToken(services);
  if (token) {
    const api = new ApiClient(await resolveServer(services, ctx.args), services, token);
    await api.call('/api/auth/sign-out', { body: {} }, [400, 401, 403]).catch(() => {});
  }
  await services.secrets.delete('session');
  await services.secrets.delete('vault-key');
  const db = await services.db();
  await deleteMeta(db, 'server_url');
  await rebuildProjection(db, await loadLocalKeys(services));
}

export async function login(ctx: Ctx): Promise<void> {
  const { services } = ctx;
  const db = await services.db();
  const server = await resolveServer(services, ctx.args);
  const local = await readLocalItems(services, db);
  if (local.length === 0) await deleteMeta(db, 'mode'); // nothing left to merge
  const signedIn = Boolean(await sessionToken(services));
  if (signedIn && !has(ctx.args, 'force') && local.length === 0) {
    const me = await bootstrap(ctx);
    emit(
      ctx,
      { signed_in: true, already: true, email: me.account.email, server },
      () => `Already signed in as ${me.account.email}.`,
    );
    return;
  }
  if (local.length > 0) checkCanMerge(ctx, local.length);
  if (!signedIn || has(ctx.args, 'force')) {
    const token = await deviceGrant(ctx, new ApiClient(server, services));
    await services.secrets.set('session', token);
    await setMeta(db, 'server_url', server);
  }
  const me = await bootstrap(ctx);

  if (local.length > 0) {
    let merged: MergeCounts & { already: number };
    try {
      merged = await mergeLocal(ctx, me, local);
    } catch (error) {
      await backToLocalMode(ctx);
      throw error;
    }
    const { already, ...uploaded } = merged;
    emit(
      ctx,
      {
        signed_in: true,
        email: me.account.email,
        server,
        vault: 'unlocked',
        merged: { ...uploaded, already },
      },
      () =>
        [
          `Signed in as ${me.account.email}. Vault unlocked.`,
          `Uploaded ${describeCounts(uploaded)} from this machine${already > 0 ? `; ${already} already in your account` : ''}.`,
        ].join('\n'),
    );
    return;
  }

  const previousUser = await getMeta<string>(db, 'user_id');
  if (previousUser && previousUser !== me.account.id) {
    // Another account: its synced records can't be read with this vault. Start this install's sync fresh.
    await new SqliteSyncStore(db).clear();
    await new SqliteSyncStore(db).setLastRev(0);
    await services.secrets.delete('vault-key');
  }
  await setMeta(db, 'user_id', me.account.id);
  await setMeta(db, 'email', me.account.email);
  if (me.device) await setMeta(db, 'device_id', me.device.id);

  let vault: 'unlocked' | 'locked' | 'none' = me.vault ? 'locked' : 'none';
  const canAsk =
    services.io.interactive || has(ctx.args, 'passphrase-stdin') || Boolean(services.env.CODEFREE_PASSPHRASE);
  if (me.vault && !has(ctx.args, 'no-unlock') && canAsk) {
    const record = await fetchVault(ctx);
    if (record) {
      await unlockVault(ctx, record, me.account.id);
      vault = 'unlocked';
    }
  }
  emit(ctx, { signed_in: true, email: me.account.email, server, vault }, () =>
    [
      `Signed in as ${me.account.email}.`,
      vault === 'none'
        ? 'Set a vault passphrase in the web app to sync keys.'
        : vault === 'locked'
          ? 'Run `codefree unlock` to use your synced keys.'
          : 'Vault unlocked.',
    ].join('\n'),
  );
}

export async function logout(ctx: Ctx): Promise<void> {
  const { services } = ctx;
  const token = await sessionToken(services);
  if (token) {
    const api = new ApiClient(await resolveServer(services, ctx.args), services, token);
    await api.call('/api/auth/sign-out', { body: {} }, [400, 401, 403]).catch(() => {});
  }
  await services.secrets.delete('session');
  await services.secrets.delete('vault-key');
  const db = await services.db();
  await deleteMeta(db, 'server_url');
  // Back to local mode: the account's records stay here, encrypted, until the next sign-in.
  await rebuildProjection(db, await loadLocalKeys(services));
  emit(
    ctx,
    { signed_out: true },
    () =>
      "Signed out. This machine is in local mode; your account's items stay here, encrypted, until you sign in.",
  );
}

export async function whoami(ctx: Ctx): Promise<void> {
  const me = await bootstrap(ctx);
  const unlocked = Boolean(await loadItemKeys(ctx.services));
  const server = await resolveServer(ctx.services, ctx.args);
  emit(
    ctx,
    {
      email: me.account.email,
      name: me.account.name,
      device: me.device,
      vault: me.vault ? (unlocked ? 'unlocked' : 'locked') : 'none',
      devices: me.devices.count,
      server,
    },
    () =>
      [
        `${me.account.name} <${me.account.email}>`,
        `Device: ${me.device?.name ?? 'unknown'} (${me.devices.count} on this account)`,
        `Vault: ${me.vault ? (unlocked ? 'unlocked' : 'locked') : 'not set up'}`,
        `Server: ${server}`,
        ...me.devices.recent.map(
          (d) => `New device: ${d.name} (${d.kind}). Revoke it on the web if it isn't yours.`,
        ),
      ].join('\n'),
  );
}

export async function unlock(ctx: Ctx): Promise<void> {
  const me = await bootstrap(ctx);
  const record = await fetchVault(ctx);
  if (!record)
    throw new CliError(
      'This account has no vault yet. Set a passphrase in the web app first.',
      ExitCode.error,
      'no_vault',
    );
  await unlockVault(ctx, record, me.account.id);
  emit(ctx, { unlocked: true }, () => 'Vault unlocked.');
}

export async function lock(ctx: Ctx): Promise<void> {
  await ctx.services.secrets.delete('vault-key');
  emit(ctx, { locked: true }, () => 'Vault locked.');
}
