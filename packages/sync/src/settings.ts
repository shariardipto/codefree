// SPDX-License-Identifier: Apache-2.0
// The settings document (ADR-042; doc/05-accounts-sync.md, settings): one small JSON document per user with their
// providers, models, profiles, aliases, MCP servers and preferences. It holds no secret: provider keys and MCP env
// values live in the encrypted key store (ADR-041), and the document names them only. Clients read it on start and
// before a change, and write it with the version they read; a conflict re-reads it and re-applies the change, which
// is why every change here is data (`SettingsChange`) and `applyChange` is a pure function.
import { z } from 'zod';

export const SETTINGS_FORMAT = 1;
/** The document's cap, as JSON (ADR-044). */
export const SETTINGS_MAX_BYTES = 8 * 1024;

const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const modelId = z.string().min(1).max(200);
const MCP_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const CapsSchema = z.object({
  requests_per_month: z.number().int().positive().max(1e9).optional(),
  tokens_per_month: z.number().int().positive().max(1e12).optional(),
});

export const ConnectionSchema = z.object({
  /** Chosen by the client that connects it; profiles point at it. */
  id,
  /** A provider id from the registry or catalog, a manifest added on a device, or `custom`. */
  provider: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  /** The provider's URL when it isn't the registry's: required for custom endpoints and manifests. */
  base_url: z.string().url().max(300).optional(),
  /** A server on the user's computer or network: the URL guard allows private addresses for it. */
  local: z.boolean().optional(),
  enabled: z.boolean(),
  /** The model to use when nothing else says which. */
  model: modelId.optional(),
  /** The models the user turned on; absent means every model the provider offers. */
  models: z.array(modelId).max(100).optional(),
  /** The key's last four characters, to tell keys apart; the key itself is in the key store. */
  key_hint: z.string().max(8).optional(),
  /** Models this account's provider answered "needs a paid plan" for: hidden on every client (ADR-045). */
  paid_models: z.array(modelId).max(100).optional(),
  /** The key's reported limits are above the free plan's, so it may be billed: every client warns (ADR-046). */
  paid_plan: z.object({ since: z.string().max(10), detail: z.string().max(200) }).optional(),
  /** Monthly caps on this key, counted on each device: past one, the key rests until the month ends (ADR-046). */
  caps: CapsSchema.optional(),
});

export const ProfileSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  mode: z.enum(['pinned', 'auto']),
  models: z.array(z.object({ model: modelId, connection_id: id.optional() })).max(20),
  strategy: z.unknown().optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
});

export const AliasSchema = z.object({
  name: z.string().min(1).max(80),
  target_kind: z.enum(['profile', 'model']),
  target: z.string().min(1).max(200),
});

export const McpServerSchema = z.object({
  name: z.string().regex(MCP_NAME),
  command: z.string().min(1).max(100),
  args: z.array(z.string().max(500)).max(30),
  /** The names of its environment values; the values are in the key store, since they're often keys. */
  env: z.array(z.string().regex(ENV_NAME)).max(20).optional(),
});

const preferenceValue = z.union([z.string().max(200), z.number(), z.boolean()]);

/** How the default route picks models (ADR-048): Auto unless set; Manual's list is in the user's order. */
const weight = z.number().min(0).max(1);
/** How Auto scores models within a size class (ADR-050): a named strategy, or the user's own weights. */
export const StrategySchema = z.union([
  z.enum(['balanced', 'quality', 'speed', 'reliability']),
  z.object({ quality: weight, speed: weight, reliability: weight, headroom: weight }),
]);

export const RoutingSchema = z.object({
  mode: z.enum(['auto', 'manual']),
  manual: z.array(z.object({ connection_id: id, model: modelId, on: z.boolean() })).max(60),
  strategy: StrategySchema.optional(),
});

export const SettingsSchema = z.object({
  format: z.literal(SETTINGS_FORMAT),
  connections: z.array(ConnectionSchema).max(50),
  profiles: z.array(ProfileSchema).max(50),
  aliases: z.array(AliasSchema).max(100),
  mcp_servers: z.array(McpServerSchema).max(30),
  /** Small client preferences, by name: the default profile, the theme and the like. */
  preferences: z.record(z.string().min(1).max(64), preferenceValue),
  routing: RoutingSchema.optional(),
});

export type Connection = z.infer<typeof ConnectionSchema>;
export type Profile = z.infer<typeof ProfileSchema>;
export type Alias = z.infer<typeof AliasSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type Routing = z.infer<typeof RoutingSchema>;
export type PreferenceValue = z.infer<typeof preferenceValue>;

export const emptySettings = (): Settings => ({
  format: SETTINGS_FORMAT,
  connections: [],
  profiles: [],
  aliases: [],
  mcp_servers: [],
  preferences: {},
});

export type SettingsProblem = 'invalid' | 'too_large' | 'not_found' | 'exists';

/** A change that can't be made, and why, in words a person reads. */
export class SettingsError extends Error {
  constructor(
    readonly problem: SettingsProblem,
    message: string,
  ) {
    super(message);
    this.name = 'SettingsError';
  }
}

/** The JSON size of a document, in bytes. */
export const settingsBytes = (settings: Settings): number =>
  new TextEncoder().encode(JSON.stringify(settings)).length;

/** The document, checked: its shape, unique names and ids, and the size cap. */
export function checkSettings(value: unknown): Settings {
  const parsed = SettingsSchema.safeParse(value);
  if (!parsed.success)
    throw new SettingsError(
      'invalid',
      `Not a settings document: ${parsed.error.issues[0]?.message ?? 'bad shape'}.`,
    );
  const settings = parsed.data;
  const repeated = (names: string[]) => names.find((n, i) => names.indexOf(n) !== i);
  const twice =
    repeated(settings.connections.map((c) => c.id)) ??
    repeated(settings.profiles.map((p) => p.name)) ??
    repeated(settings.aliases.map((a) => a.name)) ??
    repeated(settings.mcp_servers.map((m) => m.name));
  if (twice !== undefined) throw new SettingsError('invalid', `${twice} appears twice.`);
  const bytes = settingsBytes(settings);
  if (bytes > SETTINGS_MAX_BYTES)
    throw new SettingsError(
      'too_large',
      `Your settings would be ${Math.ceil(bytes / 1024)} KB; they can be ${SETTINGS_MAX_BYTES / 1024} KB at most. Remove a connection, a profile or some models first.`,
    );
  return settings;
}

/** Every change a client can make, as data, so it can be applied again to a newer document after a conflict. */
export type SettingsChange =
  | { op: 'connect'; connection: Connection }
  | { op: 'disconnect'; id: string }
  | { op: 'enable'; id: string; enabled: boolean }
  | { op: 'pick_model'; id: string; model: string | null }
  | { op: 'set_models'; id: string; models: string[] | null }
  | { op: 'set_key_hint'; id: string; hint: string | null }
  | { op: 'mark_paid_model'; id: string; model: string }
  | { op: 'set_caps'; id: string; caps: z.infer<typeof CapsSchema> | null }
  | { op: 'set_mode'; mode: Routing['mode'] }
  | { op: 'set_manual'; entries: Routing['manual'] }
  | { op: 'set_strategy'; strategy: NonNullable<Routing['strategy']> }
  | { op: 'mark_paid_plan'; id: string; since: string; detail: string }
  | { op: 'put_profile'; profile: Profile }
  | { op: 'remove_profile'; name: string }
  | { op: 'put_alias'; alias: Alias }
  | { op: 'remove_alias'; name: string }
  | { op: 'put_mcp_server'; server: McpServer }
  | { op: 'remove_mcp_server'; name: string }
  | { op: 'set_preference'; name: string; value: PreferenceValue | null };

function connection(settings: Settings, id: string): Connection {
  const found = settings.connections.find((c) => c.id === id);
  if (!found) throw new SettingsError('not_found', `No connection ${id}.`);
  return found;
}

const replace = <T>(list: readonly T[], match: (item: T) => boolean, next: T): T[] => {
  const at = list.findIndex(match);
  return at === -1 ? [...list, next] : list.map((item, i) => (i === at ? next : item));
};

function withConnection(settings: Settings, id: string, edit: (c: Connection) => Connection): Settings {
  const current = connection(settings, id);
  return { ...settings, connections: replace(settings.connections, (c) => c.id === id, edit(current)) };
}

/** The document with one change made, checked. It never changes `settings` itself. */
export function applyChange(settings: Settings, change: SettingsChange): Settings {
  let next: Settings;
  switch (change.op) {
    case 'connect':
      if (settings.connections.some((c) => c.id === change.connection.id))
        throw new SettingsError('exists', `Connection ${change.connection.id} already exists.`);
      next = { ...settings, connections: [...settings.connections, change.connection] };
      break;
    case 'disconnect':
      connection(settings, change.id);
      next = {
        ...settings,
        connections: settings.connections.filter((c) => c.id !== change.id),
        // A profile entry for the connection goes with it; the profile stays.
        profiles: settings.profiles.map((p) => ({
          ...p,
          models: p.models.filter((m) => m.connection_id !== change.id),
        })),
      };
      break;
    case 'enable':
      next = withConnection(settings, change.id, (c) => ({ ...c, enabled: change.enabled }));
      break;
    case 'pick_model':
      next = withConnection(settings, change.id, ({ model: _, ...c }) =>
        change.model === null ? c : { ...c, model: change.model },
      );
      break;
    case 'set_models':
      next = withConnection(settings, change.id, ({ models: _, ...c }) =>
        change.models === null ? c : { ...c, models: [...new Set(change.models)] },
      );
      break;
    case 'set_key_hint':
      next = withConnection(settings, change.id, ({ key_hint: _, ...c }) =>
        change.hint === null ? c : { ...c, key_hint: change.hint },
      );
      break;
    case 'mark_paid_model':
      next = withConnection(settings, change.id, (c) =>
        c.paid_models?.includes(change.model)
          ? c
          : { ...c, paid_models: [...(c.paid_models ?? []), change.model].slice(-100) },
      );
      break;
    case 'set_caps':
      next = withConnection(settings, change.id, ({ caps: _, ...c }) =>
        change.caps && Object.keys(change.caps).length > 0 ? { ...c, caps: change.caps } : c,
      );
      break;
    case 'set_mode':
      next = {
        ...settings,
        routing: { ...settings.routing, mode: change.mode, manual: settings.routing?.manual ?? [] },
      };
      break;
    case 'set_manual':
      next = {
        ...settings,
        routing: { ...settings.routing, mode: settings.routing?.mode ?? 'auto', manual: change.entries },
      };
      break;
    case 'set_strategy':
      next = {
        ...settings,
        routing: {
          mode: settings.routing?.mode ?? 'auto',
          manual: settings.routing?.manual ?? [],
          strategy: change.strategy,
        },
      };
      break;
    case 'mark_paid_plan':
      next = withConnection(settings, change.id, (c) => ({
        ...c,
        paid_plan: { since: change.since, detail: change.detail.slice(0, 200) },
      }));
      break;
    case 'put_profile':
      next = {
        ...settings,
        profiles: replace(settings.profiles, (p) => p.name === change.profile.name, change.profile),
      };
      break;
    case 'remove_profile':
      if (!settings.profiles.some((p) => p.name === change.name))
        throw new SettingsError('not_found', `No profile ${change.name}.`);
      next = { ...settings, profiles: settings.profiles.filter((p) => p.name !== change.name) };
      break;
    case 'put_alias':
      next = {
        ...settings,
        aliases: replace(settings.aliases, (a) => a.name === change.alias.name, change.alias),
      };
      break;
    case 'remove_alias':
      next = { ...settings, aliases: settings.aliases.filter((a) => a.name !== change.name) };
      break;
    case 'put_mcp_server':
      next = {
        ...settings,
        mcp_servers: replace(settings.mcp_servers, (m) => m.name === change.server.name, change.server),
      };
      break;
    case 'remove_mcp_server':
      if (!settings.mcp_servers.some((m) => m.name === change.name))
        throw new SettingsError('not_found', `No MCP server ${change.name}.`);
      next = { ...settings, mcp_servers: settings.mcp_servers.filter((m) => m.name !== change.name) };
      break;
    case 'set_preference': {
      const { [change.name]: _, ...rest } = settings.preferences;
      next = {
        ...settings,
        preferences: change.value === null ? rest : { ...rest, [change.name]: change.value },
      };
      break;
    }
  }
  return checkSettings(next);
}

/** How a client reads and writes the document: the API, or a local store in tests. */
export interface SettingsStore {
  read(): Promise<{ settings: Settings; version: string }>;
  /** Writes if the stored version is still `version`; otherwise says it conflicted. */
  write(settings: Settings, version: string): Promise<{ ok: true; version: string } | { ok: false }>;
}

/**
 * Makes changes on the latest document: reads, applies, writes with the version read, and on a conflict (someone
 * wrote in between) reads again and re-applies, a few times at most.
 */
export async function updateSettings(
  store: SettingsStore,
  changes: readonly SettingsChange[],
  attempts = 3,
): Promise<{ settings: Settings; version: string }> {
  for (let i = 0; i < attempts; i++) {
    const { settings, version } = await store.read();
    const next = changes.reduce(applyChange, settings);
    const written = await store.write(next, version);
    if (written.ok) return { settings: next, version: written.version };
  }
  throw new SettingsError('invalid', 'Your settings kept changing elsewhere while saving. Try again.');
}
