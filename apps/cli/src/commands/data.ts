// SPDX-License-Identifier: Apache-2.0
// providers, models, profiles, tokens, usage and sync: the local data commands. Changes go to the settings document
// (settings-sync.ts): the account's when signed in, this machine's in local mode.
import { listModels, type ProviderEndpoint } from '@codefree/adapters';
import { catalogProvider } from '@codefree/catalog';
import { clientSchema as c } from '@codefree/db/client';
import { assertUrlAllowed, UrlBlockedError } from '@codefree/gateway-core/server';
import { PROVIDERS } from '@codefree/registry';
import {
  type Connection,
  keyHint,
  type ModelEntry,
  type Profile,
  type Settings,
  type SettingsChange,
} from '@codefree/sync';
import { desc, eq, gte, like } from 'drizzle-orm';
import { flag, flagAll, has } from '../args.js';
import { cachedCatalog, loadCliCatalog, modelEntry } from '../catalog.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { reloadGateway } from '../gateway-reload.js';
import { ask } from '../io.js';
import { getMeta } from '../local.js';
import { isLocalProvider, localProviders } from '../manifests.js';
import { endpointFor, freeKind, isFreeModel, loadResolverData, providerInfo } from '../resolver-data.js';
import {
  cachedSettings,
  changeSettings,
  keyValue,
  pullSettings,
  rebuildFromSettings,
  rememberModels,
} from '../settings-sync.js';
import { modelHealth, testModel } from '../stats.js';
import { currentBalances } from '../usage-upload.js';
import { type Ctx, emit, sessionToken } from './common.js';

async function readKey(ctx: Ctx, providerName: string): Promise<string> {
  const key = has(ctx.args, 'key-stdin')
    ? (await ctx.services.io.readStdin()).trim()
    : await ask(ctx.services.io, `${providerName} API key: `, 'use --key-stdin', true);
  if (!key) throw usageError('The key is empty.');
  return key;
}

export async function discover(
  ctx: Ctx,
  endpoint: ProviderEndpoint,
  apiKey: string | undefined,
): Promise<string[]> {
  try {
    const models = await listModels(endpoint, { ...(apiKey ? { apiKey } : {}), fetch: ctx.services.fetch });
    return models.map((m) => m.id);
  } catch (error) {
    throw new CliError(
      `The provider refused the request: ${error instanceof Error ? error.message : String(error)}`,
      ExitCode.error,
      'provider_test_failed',
    );
  }
}

/** Connects a provider; `given` is a key from an import, else it's read from --key-stdin or asked for. */
export async function providersAdd(ctx: Ctx, providerId: string | undefined, given?: string): Promise<void> {
  const added = await localProviders(await ctx.services.db());
  if (!providerId)
    throw usageError(
      `Usage: codefree providers add <provider> [--key-stdin]. Providers: ${[...PROVIDERS, ...added].map((p) => p.id).join(', ')}, custom`,
    );
  const info = providerInfo(providerId, added);
  const fromManifest = isLocalProvider(info);
  const baseUrl = flag(ctx.args, 'base-url');
  if (!info && providerId !== 'custom')
    throw usageError(`Unknown provider '${providerId}'. Use \`custom --base-url <url>\` for others.`);
  if (!info && !baseUrl) throw usageError('A custom provider needs --base-url.');
  const local = info?.local === true || has(ctx.args, 'local');
  const endpoint = endpointFor(providerId, baseUrl ?? null, added);
  if (!endpoint) throw usageError('Missing --base-url.');
  if (!info || local || baseUrl || fromManifest) {
    try {
      await assertUrlAllowed(endpoint.baseUrl, { allowPrivate: local });
    } catch (error) {
      if (error instanceof UrlBlockedError) throw new CliError(error.message, ExitCode.usage, 'url_blocked');
      throw error;
    }
  }
  const name = info?.name ?? 'Custom endpoint';
  const db = await ctx.services.db();
  const { catalog } =
    info && !fromManifest ? await loadCliCatalog(ctx.services, ctx.args) : { catalog: null };
  // Only free models are connected (ADR-045): a registry provider needs a rule on the free list.
  const own = !info || local || fromManifest;
  const listed = catalogProvider(catalog, providerId);
  // A provider the catalog lists without a free rule has no free model. Without the catalog nothing is known to
  // be free yet: the connection is saved, and its models route once the catalog says they're free.
  if (!own && listed && !listed.free)
    throw new CliError(
      `${name} has no free models on Codefree's free list, so Codefree doesn't connect it.`,
      ExitCode.usage,
      'not_free',
    );
  const keyless = endpoint.auth.type === 'none' || listed?.free?.keyless === true;
  const secret = keyless ? undefined : (given ?? (await readKey(ctx, name)));
  const requested = flagAll(ctx.args, 'model');
  // --embedding <id>: an embedding model, for /v1/embeddings (the catalog marks the ones it knows).
  const embeddings = flagAll(ctx.args, 'embedding');
  const discovered = has(ctx.args, 'no-test') ? [] : await discover(ctx, endpoint, secret);
  const modelIds = [...new Set([...(requested.length > 0 ? requested : discovered), ...embeddings])];
  if (modelIds.length === 0) throw usageError('No models found. Name them with --model <id>.');
  // The catalog lists a known provider's models on every device; anything else names its models in the document.
  const inCatalog = catalogProvider(catalog, providerId) !== undefined;
  const connection: Connection = {
    id: crypto.randomUUID(),
    provider: info ? providerId : 'custom',
    label: flag(ctx.args, 'label') ?? name,
    // A manifest added here isn't on the user's other devices: there the URL makes it a custom endpoint.
    ...(baseUrl || fromManifest ? { base_url: endpoint.baseUrl } : {}),
    ...(local ? { local: true } : {}),
    enabled: true,
    ...(requested[0] ? { model: requested[0] } : {}),
    ...(requested.length > 0 || !inCatalog ? { models: modelIds.slice(0, 100) } : {}),
    ...(secret ? { key_hint: keyHint(secret) } : {}),
  };
  // This machine keeps the facts it learned (context windows, tools), so it routes exactly as before.
  await rememberModels(
    db,
    connection.id,
    modelIds.map((id) => modelEntry(catalog, providerId, id, { embedding: embeddings.includes(id) })),
  );
  await changeSettings(
    ctx,
    [{ op: 'connect', connection }],
    secret ? { set: [{ ref: connection.id, value: secret }] } : {},
  );
  const free = own ? modelIds : modelIds.filter((id) => isFreeModel(listed, id));
  const note = listed?.free?.kind === 'plan' ? listed.free.billing_note : undefined;
  emit(
    ctx,
    {
      id: connection.id,
      provider: connection.provider,
      models: free.length,
      ...(note ? { billing_note: note } : {}),
    },
    () =>
      `Added ${connection.label} with ${free.length} free models (${connection.id}).${note ? `\n${note}` : ''}`,
  );
}

async function connectionOrThrow(ctx: Ctx, id: string | undefined) {
  if (!id) throw usageError('Name a connection id (see `codefree providers list`).');
  const db = await ctx.services.db();
  const [row] = await db
    .select()
    .from(c.connection)
    .where(like(c.connection.id, `${id}%`));
  if (!row) throw new CliError(`No connection ${id}.`, ExitCode.error, 'not_found');
  return row;
}

export async function providers(
  ctx: Ctx,
  action: string | undefined,
  target: string | undefined,
): Promise<void> {
  const db = await ctx.services.db();
  if (action === 'add') return providersAdd(ctx, target);
  if (action === undefined || action === 'list') {
    const rows = await db.select().from(c.connection);
    const creds = await db.select().from(c.credential);
    const catalog = await cachedCatalog(ctx.services);
    const list = rows.map((r) => {
      const probe = catalogProvider(catalog, r.providerId ?? '')?.probe;
      const facts = (r.discovery ?? {}) as { enabled?: boolean; model?: string | null };
      return {
        id: r.id,
        provider: r.providerId,
        label: r.label,
        enabled: facts.enabled !== false,
        model: facts.model ?? null,
        models: r.enabledModels.length,
        keys: creds.filter((k) => k.connectionId === r.id).map((k) => k.hint),
        disabled:
          probe?.ok === false ? { since: probe.since ?? probe.checked, detail: probe.detail ?? null } : null,
      };
    });
    emit(ctx, list, () =>
      list.length === 0
        ? 'No providers yet. Add one with `codefree providers add <provider>`.'
        : list
            .map(
              (p) =>
                `${p.id.slice(0, 8)}  ${p.label}  ${p.models} models  ${p.keys.join(', ') || 'no key'}${
                  p.enabled ? '' : '  (turned off)'
                }${p.disabled ? `  (disabled by the nightly probe since ${p.disabled.since})` : ''}`,
            )
            .join('\n'),
    );
    return;
  }
  if (action === 'test') {
    const conn = await connectionOrThrow(ctx, target);
    const endpoint = endpointFor(conn.providerId ?? 'custom', conn.baseUrl, await localProviders(db));
    if (!endpoint) throw new CliError('This connection has no endpoint.', ExitCode.error);
    const secret = await keyValue(ctx.services, conn.id);
    const models = await discover(ctx, endpoint, secret);
    emit(
      ctx,
      { id: conn.id, ok: true, models: models.length },
      () => `${conn.label} works: ${models.length} models.`,
    );
    return;
  }
  if (action === 'remove') {
    const conn = await connectionOrThrow(ctx, target);
    await changeSettings(ctx, [{ op: 'disconnect', id: conn.id }], { remove: [conn.id] });
    emit(ctx, { removed: conn.id }, () => `Removed ${conn.label}.`);
    return;
  }
  if (action === 'enable' || action === 'disable') {
    const conn = await connectionOrThrow(ctx, target);
    const enabled = action === 'enable';
    await changeSettings(ctx, [{ op: 'enable', id: conn.id, enabled }]);
    emit(ctx, { id: conn.id, enabled }, () => `${enabled ? 'Turned on' : 'Turned off'} ${conn.label}.`);
    return;
  }
  throw usageError('Usage: codefree providers add|list|test|enable|disable|remove');
}

/**
 * `models use <model>`: the model to use. It becomes the connection's chosen model and the default profile's only
 * model, so `chat`, `setup` and the tools use it (the simple flow: sign in, provider, key, model, use).
 */
async function useModel(ctx: Ctx, model: string | undefined): Promise<void> {
  if (!model) throw usageError('Usage: codefree models use <model> [--connection <id>] [--profile <name>]');
  const db = await ctx.services.db();
  const rows = await db.select().from(c.connection);
  const named = flag(ctx.args, 'connection');
  const conn = named
    ? rows.find((r) => r.id.startsWith(named))
    : (rows.find((r) => r.enabledModels.includes(model)) ?? (rows.length === 1 ? rows[0] : undefined));
  if (!conn)
    throw new CliError(
      named ? `No connection ${named}.` : `No connection offers ${model}. See \`codefree models\`.`,
      ExitCode.usage,
      'not_found',
    );
  const { settings } = await cachedSettings(db);
  const preferred = settings.preferences.default_profile;
  const name =
    flag(ctx.args, 'profile') ??
    (typeof preferred === 'string' ? preferred : undefined) ??
    settings.profiles[0]?.name ??
    'coding';
  const profile: Profile = { name, mode: 'pinned', models: [{ model, connection_id: conn.id }] };
  const changes: SettingsChange[] = [
    { op: 'pick_model', id: conn.id, model },
    { op: 'put_profile', profile },
    { op: 'set_preference', name: 'default_profile', value: name },
  ];
  await changeSettings(ctx, changes);
  emit(
    ctx,
    { model, connection: conn.id, profile: name },
    () =>
      `Using ${model} from ${conn.label}, as codefree/${name}. Tools you set up with \`codefree setup\` use it.`,
  );
}

const FREE_LABEL = { model: 'free model', plan: 'free plan', own: 'your server' } as const;

const MODES_USAGE =
  'Usage: codefree models [list] | use <model> | mode auto|manual | enable <model>… | disable <model>… | order <model>…';

/**
 * `models mode auto|manual`, `enable|disable <model>…` and `order <model>…` (ADR-048). Auto, the default, uses every
 * free model best first; Manual uses the models turned on, in the user's order. A model is `provider/model` or a model
 * id. The default profile follows the mode, so a pinned profile of that name gives way when the mode is set.
 */
async function modelMode(ctx: Ctx, action: string, names: readonly string[]): Promise<void> {
  const db = await ctx.services.db();
  const { settings } = await cachedSettings(db);
  const routing = settings.routing ?? { mode: 'auto' as const, manual: [] };
  const preferred = settings.preferences.default_profile;
  const fallback = typeof preferred === 'string' ? preferred : 'coding';
  const data = await loadResolverData(db, undefined, (await loadCliCatalog(ctx.services, ctx.args)).catalog);
  const free = data.connections.flatMap((c) =>
    c.models
      .filter((m) => !m.paid && !m.embedding && !m.media)
      .map((m) => ({ connection_id: c.id, provider: c.provider, model: m.id })),
  );
  const find = (name: string) => {
    const found = free.find((f) => f.model === name || `${f.provider}/${f.model}` === name);
    if (!found) throw usageError(`No free model called '${name}'. See \`codefree models\`.`);
    return found;
  };
  const same = (a: { connection_id: string; model: string }, b: { connection_id: string; model: string }) =>
    a.connection_id === b.connection_id && a.model === b.model;
  const changes: SettingsChange[] = [];
  let mode = routing.mode;
  let entries = [...routing.manual];
  if (action === 'mode') {
    const wanted = names[0];
    if (wanted !== 'auto' && wanted !== 'manual') throw usageError(MODES_USAGE);
    mode = wanted;
    changes.push({ op: 'set_mode', mode });
    if (mode === 'manual' && entries.length === 0) {
      entries = free.slice(0, 60).map((f) => ({ connection_id: f.connection_id, model: f.model, on: true }));
      changes.push({ op: 'set_manual', entries });
    }
    if (settings.profiles.some((p) => p.name === fallback))
      changes.push({ op: 'remove_profile', name: fallback });
  } else {
    if (names.length === 0) throw usageError(MODES_USAGE);
    const picked = names.map(find);
    if (action === 'order') {
      const first = picked.map((p) => ({
        connection_id: p.connection_id,
        model: p.model,
        on: entries.find((e) => same(e, p))?.on ?? true,
      }));
      entries = [...first, ...entries.filter((e) => !picked.some((p) => same(e, p)))];
    } else {
      for (const p of picked) {
        const entry = { connection_id: p.connection_id, model: p.model, on: action === 'enable' };
        const at = entries.findIndex((e) => same(e, p));
        if (at >= 0) entries[at] = entry;
        else entries.push(entry);
      }
    }
    entries = entries.slice(0, 60);
    changes.push({ op: 'set_manual', entries });
  }
  await changeSettings(ctx, changes);
  const on = entries.filter((e) => e.on);
  emit(ctx, { mode, manual: entries }, () =>
    mode === 'auto'
      ? `Mode: Auto. Tools set up for codefree/${fallback} use every free model, best first.`
      : `Mode: Manual. ${on.length} model${on.length === 1 ? '' : 's'} on, in this order: ${on.map((e) => e.model).join(' → ') || 'none yet'}.`,
  );
}

export async function models(ctx: Ctx, action?: string, target?: string): Promise<void> {
  if (action === 'use') return useModel(ctx, target);
  if (action === 'mode' || action === 'enable' || action === 'disable' || action === 'order')
    return modelMode(ctx, action, ctx.args.positionals.slice(2));
  if (action === 'health') {
    const health = await modelHealth(ctx.services);
    return emit(
      ctx,
      health,
      () =>
        health.models
          .map(
            (m) =>
              `${m.provider}/${m.model}  ${m.state}${m.until ? ` until ${m.until} (${m.reason})` : ''}${m.ttft_ms ? `  first token ${m.ttft_ms} ms` : ''}`,
          )
          .join('\n') || 'No free models yet.',
    );
  }
  if (action === 'test') {
    if (!target) throw usageError('Usage: codefree models test <model>');
    const result = await testModel(ctx.services, target);
    emit(ctx, result, () =>
      result.ok
        ? `${result.provider}/${result.model} answered in ${result.latency_ms} ms.`
        : `${result.model}: ${result.error}`,
    );
    if (!result.ok)
      throw new CliError(result.error ?? 'The model did not answer.', ExitCode.error, 'model_test_failed');
    return;
  }
  if (action === 'strategy') {
    const weights = flag(ctx.args, 'weights');
    let strategy: NonNullable<NonNullable<Settings['routing']>['strategy']>;
    if (weights) {
      const [quality, speed, reliability, headroom] = weights.split(',').map(Number);
      const all = [quality, speed, reliability, headroom];
      if (
        all.some((w) => w === undefined || !Number.isFinite(w) || w < 0 || w > 1) ||
        all.every((w) => w === 0)
      )
        throw usageError('--weights takes four numbers from 0 to 1: quality,speed,reliability,headroom.');
      strategy = {
        quality: quality as number,
        speed: speed as number,
        reliability: reliability as number,
        headroom: headroom as number,
      };
    } else if (
      target === 'balanced' ||
      target === 'quality' ||
      target === 'speed' ||
      target === 'reliability'
    ) {
      strategy = target;
    } else
      throw usageError(
        'Usage: codefree models strategy balanced|quality|speed|reliability | --weights q,s,r,h',
      );
    await changeSettings(ctx, [{ op: 'set_strategy', strategy }]);
    return emit(
      ctx,
      { strategy },
      () =>
        `Auto ranks by ${typeof strategy === 'string' ? strategy : 'your weights'} within each size class.`,
    );
  }
  if (action !== undefined && action !== 'list') throw usageError(MODES_USAGE);
  const db = await ctx.services.db();
  const rows = await db.select().from(c.connection);
  const added = await localProviders(db);
  const { catalog } = await loadCliCatalog(ctx.services, ctx.args);
  // Only free models are listed (ADR-045): the free list's kind, or `own` for the user's own servers and URLs.
  const list = rows.flatMap((r) => {
    const discovery = r.discovery as { models?: ModelEntry[]; local?: boolean } | null;
    const facts = discovery?.models ?? [];
    const info = providerInfo(r.providerId ?? '', added);
    const own = !info || isLocalProvider(info) || info.local === true || discovery?.local === true;
    const listed = catalogProvider(catalog, r.providerId ?? '');
    return r.enabledModels.flatMap((model) => {
      const free: keyof typeof FREE_LABEL | undefined = own ? 'own' : freeKind(listed, model);
      if (!free) return [];
      const f = facts.find((m) => m.id === model);
      return [
        {
          model,
          provider: r.providerId,
          connection: r.id,
          free,
          context_window: f?.context_window ?? null,
          tools: f?.tools ?? null,
          assumed: f?.assumed === true,
        },
      ];
    });
  });
  emit(ctx, list, () =>
    list.length
      ? list
          .map(
            (m) =>
              `${m.provider}/${m.model}  ${FREE_LABEL[m.free]}${m.assumed ? '  (facts assumed: not in the catalog yet)' : ''}`,
          )
          .join('\n')
      : 'No models yet.',
  );
}

/**
 * `catalog [--refresh]`: which catalog this machine trusts. --refresh fetches it now and gives models that had
 * assumed facts the catalog's, where it knows them.
 */
export async function catalogCommand(ctx: Ctx): Promise<void> {
  const refresh = has(ctx.args, 'refresh');
  const loaded = await loadCliCatalog(ctx.services, ctx.args, { force: refresh });
  let updated = 0;
  if (refresh && loaded.catalog) {
    // The models discovered here learn the catalog's facts; nothing synced changes.
    const db = await ctx.services.db();
    for (const row of await db.select().from(c.connection)) {
      const models = (await getMeta<ModelEntry[]>(db, `models:${row.id}`)) ?? [];
      if (!row.providerId || !models.some((m) => m.assumed)) continue;
      const next = models.map((m) =>
        m.assumed ? modelEntry(loaded.catalog, row.providerId as string, m.id) : m,
      );
      const learned = next.filter((m, i) => models[i]?.assumed && !m.assumed).length;
      if (learned === 0) continue;
      await rememberModels(db, row.id, next);
      updated += learned;
    }
    if (updated > 0) {
      await rebuildFromSettings(ctx.services);
      await reloadGateway(ctx.services);
    }
  }
  const { catalog } = loaded;
  emit(
    ctx,
    {
      source: loaded.source,
      generated_at: catalog?.generated_at ?? null,
      fetched_at: loaded.fetchedAt ? new Date(loaded.fetchedAt).toISOString() : null,
      providers: catalog?.providers.length ?? 0,
      models: catalog?.providers.reduce((n, p) => n + p.models.length, 0) ?? 0,
      problem: loaded.problem ?? null,
      ...(refresh ? { updated_models: updated } : {}),
    },
    () =>
      [
        catalog
          ? `Catalog of ${catalog.generated_at}: ${catalog.providers.length} providers (signature checked).`
          : 'No catalog yet: new models get assumed facts until one can be fetched.',
        ...(loaded.problem === 'bad_signature'
          ? ['A newer copy failed its signature check and was ignored.']
          : loaded.problem === 'unreachable'
            ? ["Couldn't reach the catalog; using what this machine has."]
            : []),
        ...(refresh ? [`Updated ${updated} models with catalog facts.`] : []),
      ].join('\n'),
  );
}

export async function profiles(
  ctx: Ctx,
  action: string | undefined,
  name: string | undefined,
): Promise<void> {
  const db = await ctx.services.db();
  if (action === undefined || action === 'list') {
    const rows = await db.select().from(c.profile);
    const models = await db.select().from(c.profileModel);
    const list = rows.map((p) => ({
      name: p.name,
      mode: p.mode,
      strategy: p.strategy,
      models: models
        .filter((m) => m.profileId === p.id)
        .sort((a, b) => a.position - b.position)
        .map((m) => m.model),
    }));
    emit(ctx, list, () =>
      list.length
        ? list.map((p) => `codefree/${p.name}  ${p.mode}  ${p.models.join(' → ') || 'all models'}`).join('\n')
        : 'No profiles yet.',
    );
    return;
  }
  if (!name) throw usageError(`Usage: codefree profiles ${action} <name>`);
  if (action === 'rename') {
    // A fallback chain is a pinned profile: renaming keeps its models and order (ADR-050).
    const to = ctx.args.positionals[3];
    const { settings } = await cachedSettings(db);
    const profile = settings.profiles.find((p) => p.name === name);
    if (!profile || !to) throw usageError('Usage: codefree profiles rename <name> <new name>');
    const changes: SettingsChange[] = [
      { op: 'remove_profile', name },
      { op: 'put_profile', profile: { ...profile, name: to } },
    ];
    if (settings.preferences.default_profile === name)
      changes.push({ op: 'set_preference', name: 'default_profile', value: to });
    await changeSettings(ctx, changes);
    return emit(ctx, { profile: to, was: name }, () => `Renamed codefree/${name} to codefree/${to}.`);
  }
  const [existing] = await db.select().from(c.profile).where(eq(c.profile.name, name));
  if (action === 'add') {
    const mode = flag(ctx.args, 'mode') ?? 'pinned';
    if (mode !== 'pinned' && mode !== 'auto') throw usageError('--mode is pinned or auto.');
    const modelList = flagAll(ctx.args, 'model');
    if (mode === 'pinned' && modelList.length === 0)
      throw usageError('A pinned profile needs at least one --model.');
    const strategy = flag(ctx.args, 'strategy');
    const profile: Profile = {
      name,
      mode,
      ...(strategy ? { strategy } : {}),
      ...(has(ctx.args, 'private') ? { filters: { privateOnly: true } } : {}),
      models: modelList.map((model) => ({ model })),
    };
    await changeSettings(ctx, [{ op: 'put_profile', profile }]);
    emit(ctx, { profile: name, mode }, () => `Saved profile codefree/${name}.`);
    return;
  }
  if (action === 'remove') {
    if (!existing) throw new CliError(`No profile ${name}.`, ExitCode.error, 'not_found');
    await changeSettings(ctx, [{ op: 'remove_profile', name }]);
    emit(ctx, { removed: name }, () => `Removed profile ${name}.`);
    return;
  }
  throw usageError('Usage: codefree profiles add|list|remove');
}

export async function tokens(ctx: Ctx, action: string | undefined, id: string | undefined): Promise<void> {
  const db = await ctx.services.db();
  if (action === undefined || action === 'list') {
    const rows = await db.select().from(c.localToken);
    const list = rows.map((t) => ({
      id: t.hash.slice(0, 12),
      tool: t.tool,
      profile: t.profile,
      created_at: t.createdAt,
      last_used_at: t.lastUsedAt,
      revoked: t.revokedAt !== null,
    }));
    emit(ctx, list, () =>
      list.length
        ? list
            .map((t) => `${t.id}  ${t.tool}  ${t.profile ?? ''}${t.revoked ? '  (revoked)' : ''}`)
            .join('\n')
        : 'No tool tokens. `codefree setup <tool>` makes one.',
    );
    return;
  }
  if (action === 'revoke') {
    if (!id) throw usageError('Usage: codefree tokens revoke <id>');
    const updated = await db
      .update(c.localToken)
      .set({ revokedAt: ctx.services.clock.now() })
      .where(like(c.localToken.hash, `${id}%`))
      .returning({ hash: c.localToken.hash });
    if (updated.length !== 1)
      throw new CliError(
        updated.length ? 'That id matches several tokens; give more of it.' : `No token ${id}.`,
        ExitCode.error,
        'not_found',
      );
    emit(ctx, { revoked: id }, () => `Revoked ${id}.`);
    return;
  }
  throw usageError('Usage: codefree tokens list|revoke');
}

/**
 * What's left (ADR-043): the balance a provider reports to the key, or else today's free-tier allowance from the
 * catalog (requests and tokens a day) minus today's use here. Providers that say neither are left out.
 */
interface Remaining {
  provider: string;
  balance?: { remaining: number; unit: string };
  free_tier?: { requests_left?: number; tokens_left?: number };
}

async function remainingToday(ctx: Ctx): Promise<Remaining[]> {
  const db = await ctx.services.db();
  const catalog = await cachedCatalog(ctx.services);
  const balances = await currentBalances(ctx.services);
  const startOfToday = Date.parse(
    `${new Date(ctx.services.clock.now()).toISOString().slice(0, 10)}T00:00:00Z`,
  );
  const today = await db.select().from(c.usageLog).where(gte(c.usageLog.at, startOfToday));
  const providers = [...new Set((await db.select().from(c.connection)).map((r) => r.providerId ?? ''))];
  return providers.flatMap((provider): Remaining[] => {
    const balance = balances.find((b) => b.provider === provider);
    if (balance) return [{ provider, balance: { remaining: balance.remaining, unit: balance.unit } }];
    const tier = catalogProvider(catalog, provider)?.free_tier;
    const rpd = typeof tier?.rpd === 'number' ? tier.rpd : undefined;
    const tpd = typeof tier?.tpd === 'number' ? tier.tpd : undefined;
    if (rpd === undefined && tpd === undefined) return [];
    const mine = today.filter((r) => r.provider === provider);
    const used = mine.reduce((n, r) => n + (r.inputTokens ?? 0) + (r.outputTokens ?? 0), 0);
    return [
      {
        provider,
        free_tier: {
          ...(rpd !== undefined
            ? { requests_left: Math.max(0, rpd - mine.filter((r) => !r.errorKind).length) }
            : {}),
          ...(tpd !== undefined ? { tokens_left: Math.max(0, tpd - used) } : {}),
        },
      },
    ];
  });
}

export async function usage(ctx: Ctx): Promise<void> {
  const days = Number(flag(ctx.args, 'days') ?? 7);
  if (!Number.isFinite(days) || days <= 0) throw usageError('--days must be a positive number.');
  const db = await ctx.services.db();
  const since = ctx.services.clock.now() - days * 86_400_000;
  const rows = await db
    .select()
    .from(c.usageLog)
    .where(gte(c.usageLog.at, since))
    .orderBy(desc(c.usageLog.at));
  const groups = new Map<
    string,
    {
      provider: string;
      model: string;
      requests: number;
      failures: number;
      input: number;
      output: number;
      latency: number;
    }
  >();
  for (const r of rows) {
    const key = `${r.provider}/${r.model}`;
    const g = groups.get(key) ?? {
      provider: r.provider,
      model: r.model,
      requests: 0,
      failures: 0,
      input: 0,
      output: 0,
      latency: 0,
    };
    g.requests += 1;
    if (r.errorKind) g.failures += 1;
    g.input += r.inputTokens ?? 0;
    g.output += r.outputTokens ?? 0;
    g.latency += r.latencyMs ?? 0;
    groups.set(key, g);
  }
  const list = [...groups.values()].map((g) => ({
    provider: g.provider,
    model: g.model,
    requests: g.requests,
    failures: g.failures,
    input_tokens: g.input,
    output_tokens: g.output,
    avg_latency_ms: Math.round(g.latency / g.requests),
  }));
  const remaining = await remainingToday(ctx);
  emit(ctx, { days, usage: list, remaining }, () =>
    [
      list.length
        ? list
            .map(
              (u) =>
                `${u.provider}/${u.model}  ${u.requests} requests (${u.failures} failed)  ${u.input_tokens}→${u.output_tokens} tokens  ${u.avg_latency_ms} ms avg`,
            )
            .join('\n')
        : `No requests in the last ${days} days.`,
      ...remaining.map((r) =>
        r.balance
          ? `${r.provider}: ${r.balance.remaining} ${r.balance.unit} left`
          : `${r.provider}: today's free tier leaves ${[
              r.free_tier?.requests_left !== undefined ? `${r.free_tier.requests_left} requests` : '',
              r.free_tier?.tokens_left !== undefined ? `${r.free_tier.tokens_left} tokens` : '',
            ]
              .filter(Boolean)
              .join(' and ')}`,
      ),
    ].join('\n'),
  );
}

/** `sync`: reads the account's settings now, whatever the last read's age (ADR-042). */
export async function sync(ctx: Ctx): Promise<void> {
  if (!(await sessionToken(ctx.services)))
    throw new CliError(
      'Not signed in: local mode has nothing to sync. Run `codefree login`.',
      ExitCode.authRequired,
      'sign_in',
    );
  const result = await pullSettings(ctx, { force: true });
  const { version } = await cachedSettings(await ctx.services.db());
  emit(ctx, { result, version }, () =>
    result === 'pulled'
      ? `Updated your settings (version ${version}).`
      : `Your settings are up to date (version ${version}).`,
  );
}
