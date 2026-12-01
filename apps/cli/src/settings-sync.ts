// SPDX-License-Identifier: Apache-2.0
// The settings document on this machine (ADR-041, ADR-042; doc/07-clients.md, CLI). REVIEW REQUIRED (keys).
//   - Signed in: the document and the keys come from the API (`GET /api/v1/settings?keys=1`). A command reads them on
//     start at most every 10 minutes (`codefree sync` forces it); a change writes with the cached version and, on a
//     conflict, reads again and re-applies (updateSettings). Keys go first, so a connection never lands without its key.
//   - Without an account (local mode, R4): the same document and keys, on this machine only.
//   - Keys are kept in the meta table sealed under this machine's local master key (local-key.ts), never in plain text.
//     The tables the gateway reads (connection, credential, profile, alias, mcp_server) are rebuilt from the document,
//     the keys, the catalog and the models discovered here.
import { catalogProvider } from '@codefree/catalog';
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import {
  applyChange,
  type Connection,
  type CredentialData,
  decryptItemData,
  emptySettings,
  encryptItemData,
  keyHint,
  type ModelEntry,
  type Settings,
  type SettingsChange,
  SettingsError,
  type SettingsStore,
  updateSettings,
} from '@codefree/sync';
import { parseArgs } from './args.js';
import { cachedCatalog, loadCliCatalog, modelEntry } from './catalog.js';
import { authedApi, type Ctx, sessionToken } from './commands/common.js';
import { CliError, ExitCode } from './errors.js';
import { clearMarks, pendingMarks } from './free-marks.js';
import { reloadGateway } from './gateway-reload.js';
import { getMeta, setMeta } from './local.js';
import { loadLocalKeys } from './local-key.js';
import type { Services } from './services.js';

/** How long a read on start stays good (ADR-042). */
export const PULL_EVERY_MS = 10 * 60_000;

export interface CachedSettings {
  settings: Settings;
  /** The server's version, `"0"` before the first read; unused in local mode. */
  version: string;
  pulledAt: number;
}

interface SettingsReply {
  settings: Settings;
  version: string;
  keys: Array<{ ref: string; hint: string; value?: string; unreadable?: boolean }>;
  /** The free models each connection's provider listed with its key, on the server (ADR-047). */
  lists?: Record<string, { models: string[]; error?: string; listed_at: number }>;
}

/** Each key, sealed under the local master key: the same at-rest format credentials always used here. */
type KeyCache = Record<string, { hint: string; sealed: string }>;

export async function cachedSettings(db: ClientDb): Promise<CachedSettings> {
  return (
    (await getMeta<CachedSettings>(db, 'settings')) ?? {
      settings: emptySettings(),
      version: '0',
      pulledAt: 0,
    }
  );
}

const keyCache = async (db: ClientDb) => (await getMeta<KeyCache>(db, 'settings_keys')) ?? {};

/** The credential id the gateway decrypts a connection's key with (items.ts, credentialSecret). */
export const credentialId = (ref: string) => `key:${ref}`;

async function seal(services: Services, ref: string, value: string) {
  const hint = keyHint(value);
  const data: CredentialData = { connection_id: ref, secret: value, hint };
  return {
    hint,
    sealed: await encryptItemData(await loadLocalKeys(services), credentialId(ref), 'credential', data),
  };
}

async function open(services: Services, ref: string, sealed: string): Promise<string | undefined> {
  try {
    const item = await decryptItemData(await loadLocalKeys(services), credentialId(ref), sealed);
    return (item.data as CredentialData).secret;
  } catch {
    return undefined;
  }
}

/** A key's value on this machine, for a command that needs it (`providers test`). */
/** Seals a secret under this machine's local master key, and opens one: for secrets kept on this device only. */
export { open as openLocally, seal as sealLocally };

export async function keyValue(services: Services, ref: string): Promise<string | undefined> {
  const sealed = (await keyCache(await services.db()))[ref]?.sealed;
  return sealed ? open(services, ref, sealed) : undefined;
}

/** A settings error, in the CLI's terms. */
function asCliError(error: unknown): unknown {
  return error instanceof SettingsError ? new CliError(error.message, ExitCode.usage, error.problem) : error;
}

async function storeReply(services: Services, reply: SettingsReply, now: number): Promise<void> {
  const db = await services.db();
  const old = await keyCache(db);
  const keys: KeyCache = {};
  for (const key of reply.keys) {
    const kept = old[key.ref];
    if (key.value !== undefined) keys[key.ref] = await seal(services, key.ref, key.value);
    else if (kept) keys[key.ref] = kept; // the server can't open it any more: keep ours
  }
  await setMeta(db, 'settings_keys', keys);
  await setMeta(db, 'settings', { settings: reply.settings, version: reply.version, pulledAt: now });
  await setMeta(db, 'model_lists', reply.lists ?? {});
}

/**
 * Reads the document and keys from the account, unless the last read is under 10 minutes old (`force` reads anyway).
 * 'pulled' when something changed. Local mode never reads.
 */
export async function pullSettings(
  ctx: Ctx,
  options: { force?: boolean } = {},
): Promise<'pulled' | 'unchanged' | 'fresh' | 'local'> {
  const { services } = ctx;
  if (!(await sessionToken(services))) return 'local';
  const db = await services.db();
  const cached = await cachedSettings(db);
  const now = services.clock.now();
  if (!options.force && now - cached.pulledAt < PULL_EVERY_MS) return 'fresh';
  const api = await authedApi(ctx);
  const res = await api.call<SettingsReply>(
    '/api/v1/settings?keys=1',
    { headers: { 'if-none-match': `"${cached.version}-k"` } },
    [304],
  );
  if (res.status === 304) {
    await setMeta(db, 'settings', { ...cached, pulledAt: now });
    return 'unchanged';
  }
  await storeReply(services, res.body, now);
  await rebuildFromSettings(services);
  await reloadGateway(services);
  return 'pulled';
}

/**
 * Makes changes: on the account when signed in, otherwise here. Keys first, then the document, then the gateway's
 * tables, and a running gateway reloads.
 */
export async function changeSettings(
  ctx: Ctx,
  requested: readonly SettingsChange[],
  keys: { set?: ReadonlyArray<{ ref: string; value: string }>; remove?: readonly string[] } = {},
): Promise<Settings> {
  const { services } = ctx;
  const db = await services.db();
  let cached = await cachedSettings(db);
  // Marks a provider's answers left on this device ride along with this write (free-marks.ts; no extra request).
  const marks = (await pendingMarks(db)).filter((m) =>
    cached.settings.connections.some((c) => c.id === m.id),
  );
  const changes = [...marks, ...requested];
  try {
    // A change that can't apply fails here, before anything is sent.
    changes.reduce(applyChange, cached.settings);
  } catch (error) {
    throw asCliError(error);
  }
  const cache = await keyCache(db);
  if (!(await sessionToken(services))) {
    for (const { ref, value } of keys.set ?? []) cache[ref] = await seal(services, ref, value);
    for (const ref of keys.remove ?? []) delete cache[ref];
    await setMeta(db, 'settings_keys', cache);
    cached = { ...cached, settings: changes.reduce(applyChange, cached.settings) };
    if (marks.length > 0) await clearMarks(db);
  } else {
    const api = await authedApi(ctx);
    // A key write bumps the account's version. If ours was current, the bumped one still matches our document;
    // if not, it stays stale, and the document write below conflicts and re-reads, as it should.
    const adopt = (version: string) => {
      if (Number(version) === Number(cached.version) + 1) cached = { ...cached, version };
    };
    for (const { ref, value } of keys.set ?? []) {
      const { body } = await api.call<{ version: string }>(`/api/v1/keys/${encodeURIComponent(ref)}`, {
        method: 'PUT',
        body: { key: value },
      });
      cache[ref] = await seal(services, ref, value);
      adopt(body.version);
    }
    for (const ref of keys.remove ?? []) {
      const res = await api.call<{ version: string }>(
        `/api/v1/keys/${encodeURIComponent(ref)}`,
        { method: 'DELETE' },
        [404],
      );
      delete cache[ref];
      if (res.status !== 404) adopt(res.body.version);
    }
    await setMeta(db, 'settings_keys', cache);
    if (changes.length > 0) {
      let first = true;
      const store: SettingsStore = {
        read: async () => {
          if (first) {
            first = false;
            return { settings: cached.settings, version: cached.version };
          }
          const { body } = await api.call<SettingsReply>('/api/v1/settings?keys=1');
          await storeReply(services, body, services.clock.now());
          return { settings: body.settings, version: body.version };
        },
        write: async (settings, version) => {
          const res = await api.call<{ version: string }>(
            '/api/v1/settings',
            { method: 'PUT', body: { settings }, headers: { 'if-match': `"${version}"` } },
            [412],
          );
          return res.status === 412 ? { ok: false } : { ok: true, version: res.body.version };
        },
      };
      try {
        const written = await updateSettings(store, changes);
        cached = { ...cached, settings: written.settings, version: written.version };
        if (marks.length > 0) await clearMarks(db);
      } catch (error) {
        throw asCliError(error);
      }
    }
  }
  await setMeta(db, 'settings', cached);
  await rebuildFromSettings(services);
  await reloadGateway(services);
  return cached.settings;
}

/** The models a connection offers here: what was discovered on this machine, else the catalog's, else the named ones. */
async function modelsFor(
  db: ClientDb,
  catalog: Awaited<ReturnType<typeof cachedCatalog>>,
  conn: Connection,
): Promise<ModelEntry[]> {
  const discovered = await getMeta<ModelEntry[]>(db, `models:${conn.id}`);
  // The catalog's models, and the free ones the provider listed for this key on the server (ADR-047).
  const listed =
    (await getMeta<Record<string, { models: string[] }>>(db, 'model_lists'))?.[conn.id]?.models ?? [];
  const fromCatalog =
    catalogProvider(catalog, conn.provider)?.models.map((m) => modelEntry(catalog, conn.provider, m.id)) ??
    [];
  const known = discovered ?? [
    ...fromCatalog,
    ...listed
      .filter((id) => !fromCatalog.some((m) => m.id === id))
      .map((id) => modelEntry(catalog, conn.provider, id)),
  ];
  const wanted = conn.models ?? (known.length === 0 && conn.model ? [conn.model] : undefined);
  if (!wanted) return known;
  return wanted.map((id) => known.find((m) => m.id === id) ?? modelEntry(catalog, conn.provider, id));
}

/** Remembers the models discovered for a connection on this machine (not synced: other machines use the catalog). */
export async function rememberModels(
  db: ClientDb,
  connectionId: string,
  models: ModelEntry[],
): Promise<void> {
  await setMeta(db, `models:${connectionId}`, models);
}

/** Rebuilds the tables the gateway reads from the document and the keys. */
export async function rebuildFromSettings(services: Services): Promise<void> {
  const db = await services.db();
  const { settings } = await cachedSettings(db);
  const keys = await keyCache(db);
  // A catalog provider's models come from the catalog: fetch it if this machine has none yet and a connection needs
  // it (one that names no models of its own). It's a static file, free.
  const needsCatalog = settings.connections.some((c) => !c.models && c.provider !== 'custom');
  const catalog =
    (await cachedCatalog(services)) ??
    (needsCatalog
      ? (await loadCliCatalog(services, parseArgs([])).catch(() => ({ catalog: null }))).catalog
      : null);
  const now = services.clock.now();
  await db.delete(c.credential);
  await db.delete(c.connection);
  await db.delete(c.profileModel);
  await db.delete(c.profile);
  await db.delete(c.modelAlias);
  await db.delete(c.mcpServer);
  for (const conn of settings.connections) {
    const models = await modelsFor(db, catalog, conn);
    await db.insert(c.connection).values({
      id: conn.id,
      providerId: conn.provider,
      baseUrl: conn.base_url ?? null,
      label: conn.label,
      enabledModels: models.map((m) => m.id),
      discovery: {
        models,
        local: conn.local ?? false,
        enabled: conn.enabled,
        model: conn.model ?? null,
        paid_models: conn.paid_models ?? [],
        paid_plan: conn.paid_plan ?? null,
      },
      health: null,
      updatedAt: now,
    });
    const key = keys[conn.id];
    if (key)
      await db.insert(c.credential).values({
        id: credentialId(conn.id),
        connectionId: conn.id,
        secretEnc: key.sealed,
        keySource: 'local',
        hint: key.hint,
        updatedAt: now,
      });
  }
  for (const profile of settings.profiles) {
    const id = `profile:${profile.name}`;
    await db.insert(c.profile).values({
      id,
      name: profile.name,
      mode: profile.mode,
      strategy: profile.strategy ?? null,
      filters: profile.filters ?? null,
      updatedAt: now,
    });
    if (profile.models.length > 0)
      await db.insert(c.profileModel).values(
        profile.models.map((m, position) => ({
          profileId: id,
          position,
          connectionId: m.connection_id ?? null,
          model: m.model,
        })),
      );
  }
  for (const alias of settings.aliases)
    await db
      .insert(c.modelAlias)
      .values({ name: alias.name, targetKind: alias.target_kind, target: alias.target, updatedAt: now });
  for (const server of settings.mcp_servers) {
    const env: Record<string, string> = {};
    for (const name of server.env ?? []) {
      const ref = `mcp:${server.name}:${name}`;
      const value = keys[ref] ? await open(services, ref, keys[ref].sealed) : undefined;
      if (value !== undefined) env[name] = value;
    }
    await db.insert(c.mcpServer).values({
      id: `mcp:${server.name}`,
      name: server.name,
      config: {
        name: server.name,
        command: server.command,
        args: server.args,
        ...(Object.keys(env).length ? { env } : {}),
      },
      updatedAt: now,
    });
  }
}

/** Forgets the account's settings and keys on this machine (sign-out). Local mode starts empty. */
export async function forgetSettings(services: Services): Promise<void> {
  const db = await services.db();
  await setMeta(db, 'settings', { settings: emptySettings(), version: '0', pulledAt: 0 });
  await setMeta(db, 'settings_keys', {});
  await rebuildFromSettings(services);
  await reloadGateway(services);
}
