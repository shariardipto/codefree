// SPDX-License-Identifier: Apache-2.0
// login, logout, whoami (doc/05-accounts-sync.md; ADR-041, ADR-042). Signing in is the browser step and nothing
// else: no passphrase, no unlock. The account's settings and keys come down at once, and a setup made here in local
// mode is brought into the account.
import { emptySettings, type SettingsChange } from '@codefree/sync';
import { ApiClient, CLI_CLIENT_ID, resolveServer } from '../api.js';
import { flag, has } from '../args.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { deleteMeta, getMeta, setMeta } from '../local.js';
import { cachedSettings, changeSettings, forgetSettings, keyValue, pullSettings } from '../settings-sync.js';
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

/** What this machine set up in local mode, with its keys, if anything. */
async function localSetup(ctx: Ctx) {
  const { settings } = await cachedSettings(await ctx.services.db());
  const empty =
    settings.connections.length +
      settings.profiles.length +
      settings.aliases.length +
      settings.mcp_servers.length ===
    0;
  if (empty) return undefined;
  const keys: Array<{ ref: string; value: string }> = [];
  const refs = [
    ...settings.connections.map((c) => c.id),
    ...settings.mcp_servers.flatMap((m) => (m.env ?? []).map((name) => `mcp:${m.name}:${name}`)),
  ];
  for (const ref of refs) {
    const value = await keyValue(ctx.services, ref);
    if (value !== undefined) keys.push({ ref, value });
  }
  return { settings, keys };
}

export interface Merged {
  connections: number;
  profiles: number;
  aliases: number;
  mcp_servers: number;
  /** Already in the account (the same, or kept as the account has it). */
  already: number;
}

/**
 * Brings a local-mode setup into the account (doc/05, local mode): what the account lacks is added, with its keys.
 * A profile, alias or MCP server the account has under the same name stays as the account has it, unless
 * `--prefer local`.
 */
async function mergeLocal(
  ctx: Ctx,
  local: NonNullable<Awaited<ReturnType<typeof localSetup>>>,
): Promise<Merged> {
  const prefer = flag(ctx.args, 'prefer');
  const account = (await cachedSettings(await ctx.services.db())).settings;
  const changes: SettingsChange[] = [];
  const counts: Merged = { connections: 0, profiles: 0, aliases: 0, mcp_servers: 0, already: 0 };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const addedConnections = new Set<string>();
  const addedServers = new Set<string>();
  for (const conn of local.settings.connections) {
    const there = account.connections.some(
      (a) =>
        a.id === conn.id ||
        (a.provider === conn.provider &&
          (a.base_url ?? null) === (conn.base_url ?? null) &&
          a.label === conn.label),
    );
    if (there) counts.already++;
    else {
      changes.push({ op: 'connect', connection: conn });
      addedConnections.add(conn.id);
      counts.connections++;
    }
  }
  const named = <T extends { name: string }>(
    mine: readonly T[],
    theirs: readonly T[],
    put: (item: T) => SettingsChange,
    key: 'profiles' | 'aliases' | 'mcp_servers',
  ) => {
    for (const item of mine) {
      const there = theirs.find((t) => t.name === item.name);
      if (there && (same(there, item) || prefer !== 'local')) counts.already++;
      else {
        changes.push(put(item));
        counts[key]++;
        if (key === 'mcp_servers') addedServers.add(item.name);
      }
    }
  };
  named(local.settings.profiles, account.profiles, (profile) => ({ op: 'put_profile', profile }), 'profiles');
  named(local.settings.aliases, account.aliases, (alias) => ({ op: 'put_alias', alias }), 'aliases');
  named(
    local.settings.mcp_servers,
    account.mcp_servers,
    (server) => ({ op: 'put_mcp_server', server }),
    'mcp_servers',
  );
  // Each added connection's key, and each added MCP server's settings (`mcp:<server>:<NAME>`).
  const keys = local.keys.filter(
    ({ ref }) =>
      addedConnections.has(ref) || (ref.startsWith('mcp:') && addedServers.has(ref.split(':')[1] ?? '')),
  );
  if (changes.length > 0 || keys.length > 0) await changeSettings(ctx, changes, { set: keys });
  return counts;
}

export async function login(ctx: Ctx): Promise<void> {
  const { services } = ctx;
  const db = await services.db();
  const server = await resolveServer(services, ctx.args);
  const signedIn = Boolean(await sessionToken(services));
  if (signedIn && !has(ctx.args, 'force')) {
    const me = await bootstrap(ctx);
    emit(
      ctx,
      { signed_in: true, already: true, email: me.account.email, server },
      () => `Already signed in as ${me.account.email}.`,
    );
    return;
  }
  const prefer = flag(ctx.args, 'prefer');
  if (prefer !== undefined && prefer !== 'local' && prefer !== 'server')
    throw usageError('--prefer takes local or server.');
  // Read before the account's settings replace them here.
  const local = signedIn ? undefined : await localSetup(ctx);
  const token = await deviceGrant(ctx, new ApiClient(server, services));
  await services.secrets.set('session', token);
  await setMeta(db, 'server_url', server);
  const me = await bootstrap(ctx);
  await setMeta(db, 'user_id', me.account.id);
  await setMeta(db, 'email', me.account.email);
  if (me.device) await setMeta(db, 'device_id', me.device.id);
  // This machine now shows the account's settings: start from an empty copy and read them.
  await setMeta(db, 'settings_keys', {});
  await setMeta(db, 'settings', { settings: emptySettings(), version: '0', pulledAt: 0 });
  await pullSettings(ctx, { force: true });
  const merged = local ? await mergeLocal(ctx, local) : undefined;
  const uploaded = merged ? merged.connections + merged.profiles + merged.aliases + merged.mcp_servers : 0;
  emit(ctx, { signed_in: true, email: me.account.email, server, ...(merged ? { merged } : {}) }, () =>
    [
      `Signed in as ${me.account.email}.`,
      ...(merged
        ? [
            `Brought ${uploaded} item${uploaded === 1 ? '' : 's'} from this machine into your account${merged.already > 0 ? `; ${merged.already} already there` : ''}.`,
          ]
        : []),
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
  await services.secrets.delete('vault-key'); // from before Phase 5
  const db = await services.db();
  await deleteMeta(db, 'server_url');
  await deleteMeta(db, 'user_id');
  await deleteMeta(db, 'email');
  // The account's settings and keys leave this machine; it starts over in local mode.
  await forgetSettings(services);
  emit(
    ctx,
    { signed_out: true },
    () => "Signed out. Your account's settings and keys are gone from this machine; it's in local mode now.",
  );
}

export async function whoami(ctx: Ctx): Promise<void> {
  const me = await bootstrap(ctx);
  const server = await resolveServer(ctx.services, ctx.args);
  const email = (await getMeta<string>(await ctx.services.db(), 'email')) ?? me.account.email;
  emit(ctx, { email, name: me.account.name, device: me.device, devices: me.devices.count, server }, () =>
    [
      `${me.account.name} <${email}>`,
      `Device: ${me.device?.name ?? 'unknown'} (${me.devices.count} on this account)`,
      `Server: ${server}`,
      ...me.devices.recent.map(
        (d) => `New device: ${d.name} (${d.kind}). Revoke it on the web if it isn't yours.`,
      ),
    ].join('\n'),
  );
}
