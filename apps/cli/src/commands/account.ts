// SPDX-License-Identifier: Apache-2.0
// login, logout, whoami, unlock, lock (doc/05-accounts-sync.md; doc/06-crypto.md, unlock).
import {
  CryptoError,
  toBase64Url,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type VaultRecord,
} from '@codefree/crypto';
import { SqliteSyncStore } from '@codefree/sync';
import { ApiClient, CLI_CLIENT_ID, resolveServer } from '../api.js';
import { flag, has } from '../args.js';
import { CliError, ExitCode } from '../errors.js';
import { ask } from '../io.js';
import { rebuildProjection } from '../items.js';
import { deleteMeta, getMeta, setMeta } from '../local.js';
import { loadItemKeys } from '../vault.js';
import { authedApi, type Ctx, emit, sessionToken } from './common.js';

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
  const keys = await loadItemKeys(ctx.services);
  if (keys) await rebuildProjection(db, keys);
}

async function fetchVault(ctx: Ctx): Promise<VaultRecord | undefined> {
  const res = await (await authedApi(ctx)).call<VaultRecord>('/api/v1/vault', {}, [404]);
  return res.status === 404 ? undefined : res.body;
}

export async function login(ctx: Ctx): Promise<void> {
  const { services } = ctx;
  const db = await services.db();
  const server = await resolveServer(services, ctx.args);
  if ((await sessionToken(services)) && !has(ctx.args, 'force')) {
    const me = await bootstrap(ctx);
    emit(
      ctx,
      { signed_in: true, already: true, email: me.account.email, server },
      () => `Already signed in as ${me.account.email}.`,
    );
    return;
  }
  const token = await deviceGrant(ctx, new ApiClient(server, services));
  await services.secrets.set('session', token);
  await setMeta(db, 'server_url', server);
  const me = await bootstrap(ctx);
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
  await deleteMeta(await services.db(), 'server_url');
  emit(ctx, { signed_out: true }, () => 'Signed out. Local data stays on this machine; the vault is locked.');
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
