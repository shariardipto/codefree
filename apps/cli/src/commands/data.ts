// SPDX-License-Identifier: Apache-2.0
// providers, models, profiles, tokens, usage and sync: the local data commands.
import { listModels, type ProviderEndpoint } from '@codefree/adapters';
import { catalogProvider } from '@codefree/catalog';
import { clientSchema as c } from '@codefree/db/client';
import { assertUrlAllowed, UrlBlockedError } from '@codefree/gateway-core/server';
import { PROVIDERS } from '@codefree/registry';
import { desc, eq, gte, like } from 'drizzle-orm';
import { flag, flagAll, has } from '../args.js';
import { cachedCatalog, loadCliCatalog, modelEntry } from '../catalog.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { ask } from '../io.js';
import {
  type ConnectionData,
  credentialSecret,
  deleteItem,
  keyHint,
  type ModelEntry,
  type ProfileData,
  writeItem,
} from '../items.js';
import { localDeviceId } from '../local.js';
import { isLocalProvider, localProviders } from '../manifests.js';
import { endpointFor, providerInfo } from '../resolver-data.js';
import { requireItemKeys } from '../vault.js';
import { type Ctx, emit, runSync, sessionToken, syncIfSignedIn } from './common.js';

async function readKey(ctx: Ctx, providerName: string): Promise<string> {
  const key = has(ctx.args, 'key-stdin')
    ? (await ctx.services.io.readStdin()).trim()
    : await ask(ctx.services.io, `${providerName} API key: `, 'use --key-stdin', true);
  if (!key) throw usageError('The key is empty.');
  return key;
}

async function discover(ctx: Ctx, endpoint: ProviderEndpoint, apiKey: string | undefined): Promise<string[]> {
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

async function providersAdd(ctx: Ctx, providerId: string | undefined): Promise<void> {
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
  const keys = await requireItemKeys(ctx.services); // after the input checks, so typos get a usage error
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
  const secret = endpoint.auth.type === 'none' ? undefined : await readKey(ctx, name);
  const requested = flagAll(ctx.args, 'model');
  // --embedding <id>: an embedding model, for /v1/embeddings (the catalog marks the ones it knows).
  const embeddings = flagAll(ctx.args, 'embedding');
  const discovered = has(ctx.args, 'no-test') ? [] : await discover(ctx, endpoint, secret);
  const modelIds = [...new Set([...(requested.length > 0 ? requested : discovered), ...embeddings])];
  if (modelIds.length === 0) throw usageError('No models found. Name them with --model <id>.');
  const db = await ctx.services.db();
  const deviceId = await localDeviceId(db);
  const now = ctx.services.clock.now();
  const { catalog } =
    info && !fromManifest ? await loadCliCatalog(ctx.services, ctx.args) : { catalog: null };
  const data: ConnectionData = {
    provider: info ? providerId : 'custom',
    label: flag(ctx.args, 'label') ?? name,
    // A manifest added here isn't on the user's other devices: there the URL makes it a custom endpoint.
    ...(baseUrl || fromManifest ? { base_url: endpoint.baseUrl } : {}),
    models: modelIds.map((id) => modelEntry(catalog, providerId, id, { embedding: embeddings.includes(id) })),
    ...(local ? { local: true } : {}),
  };
  const connectionId = await writeItem(db, keys, deviceId, 'connection', data, { now });
  if (secret)
    await writeItem(
      db,
      keys,
      deviceId,
      'credential',
      { connection_id: connectionId, secret, hint: keyHint(secret) },
      { now },
    );
  await syncIfSignedIn(ctx);
  emit(
    ctx,
    { id: connectionId, provider: data.provider, models: modelIds.length },
    () => `Added ${data.label} with ${modelIds.length} models (${connectionId}).`,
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
      return {
        id: r.id,
        provider: r.providerId,
        label: r.label,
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
                  p.disabled ? `  (disabled by the nightly probe since ${p.disabled.since})` : ''
                }`,
            )
            .join('\n'),
    );
    return;
  }
  if (action === 'test') {
    const conn = await connectionOrThrow(ctx, target);
    const endpoint = endpointFor(conn.providerId ?? 'custom', conn.baseUrl, await localProviders(db));
    if (!endpoint) throw new CliError('This connection has no endpoint.', ExitCode.error);
    const [cred] = await db.select().from(c.credential).where(eq(c.credential.connectionId, conn.id));
    const secret = cred
      ? await credentialSecret(await requireItemKeys(ctx.services), cred.id, cred.secretEnc)
      : undefined;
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
    const deviceId = await localDeviceId(db);
    const now = ctx.services.clock.now();
    const local = !(await sessionToken(ctx.services));
    for (const cred of await db.select().from(c.credential).where(eq(c.credential.connectionId, conn.id))) {
      await deleteItem(db, deviceId, cred.id, now, local);
    }
    await deleteItem(db, deviceId, conn.id, now, local);
    await syncIfSignedIn(ctx);
    emit(ctx, { removed: conn.id }, () => `Removed ${conn.label}.`);
    return;
  }
  throw usageError('Usage: codefree providers add|list|test|remove');
}

export async function models(ctx: Ctx): Promise<void> {
  const db = await ctx.services.db();
  const rows = await db.select().from(c.connection);
  const list = rows.flatMap((r) => {
    const facts = (r.discovery as { models?: ModelEntry[] } | null)?.models ?? [];
    return r.enabledModels.map((model) => {
      const f = facts.find((m) => m.id === model);
      return {
        model,
        provider: r.providerId,
        connection: r.id,
        context_window: f?.context_window ?? null,
        tools: f?.tools ?? null,
        assumed: f?.assumed === true,
      };
    });
  });
  emit(ctx, list, () =>
    list.length
      ? list
          .map(
            (m) => `${m.provider}/${m.model}${m.assumed ? '  (facts assumed: not in the catalog yet)' : ''}`,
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
    const keys = await requireItemKeys(ctx.services);
    const db = await ctx.services.db();
    const deviceId = await localDeviceId(db);
    const now = ctx.services.clock.now();
    for (const row of await db.select().from(c.connection)) {
      const facts = (row.discovery as { models?: ModelEntry[]; local?: boolean } | null) ?? {};
      const models = facts.models ?? [];
      if (!row.providerId || !models.some((m) => m.assumed)) continue;
      const next = models.map((m) =>
        m.assumed ? modelEntry(loaded.catalog, row.providerId as string, m.id) : m,
      );
      const learned = next.filter((m, i) => models[i]?.assumed && !m.assumed).length;
      if (learned === 0) continue;
      const data: ConnectionData = {
        provider: row.providerId,
        label: row.label,
        ...(row.baseUrl ? { base_url: row.baseUrl } : {}),
        models: next,
        ...(facts.local ? { local: true } : {}),
      };
      await writeItem(db, keys, deviceId, 'connection', data, { itemId: row.id, now });
      updated += learned;
    }
    if (updated > 0) await syncIfSignedIn(ctx);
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
  const keys = await requireItemKeys(ctx.services);
  const deviceId = await localDeviceId(db);
  const now = ctx.services.clock.now();
  const [existing] = await db.select().from(c.profile).where(eq(c.profile.name, name));
  if (action === 'add') {
    const mode = flag(ctx.args, 'mode') ?? 'pinned';
    if (mode !== 'pinned' && mode !== 'auto') throw usageError('--mode is pinned or auto.');
    const modelList = flagAll(ctx.args, 'model');
    if (mode === 'pinned' && modelList.length === 0)
      throw usageError('A pinned profile needs at least one --model.');
    const strategy = flag(ctx.args, 'strategy');
    const data: ProfileData = {
      name,
      mode,
      ...(strategy ? { strategy } : {}),
      ...(has(ctx.args, 'private') ? { filters: { privateOnly: true } } : {}),
      models: modelList.map((model) => ({ model })),
    };
    await writeItem(db, keys, deviceId, 'profile', data, {
      now,
      ...(existing ? { itemId: existing.id } : {}),
    });
    await syncIfSignedIn(ctx);
    emit(ctx, { profile: name, mode }, () => `Saved profile codefree/${name}.`);
    return;
  }
  if (action === 'remove') {
    if (!existing) throw new CliError(`No profile ${name}.`, ExitCode.error, 'not_found');
    await deleteItem(db, deviceId, existing.id, now, keys.source === 'local');
    await syncIfSignedIn(ctx);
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
      origin: t.origin,
      created_at: t.createdAt,
      last_used_at: t.lastUsedAt,
      revoked: t.revokedAt !== null,
    }));
    emit(ctx, list, () =>
      list.length
        ? list
            .map((t) => `${t.id}  ${t.tool}  ${t.origin ?? t.profile ?? ''}${t.revoked ? '  (revoked)' : ''}`)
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
  emit(ctx, { days, usage: list }, () =>
    list.length
      ? list
          .map(
            (u) =>
              `${u.provider}/${u.model}  ${u.requests} requests (${u.failures} failed)  ${u.input_tokens}→${u.output_tokens} tokens  ${u.avg_latency_ms} ms avg`,
          )
          .join('\n')
      : `No requests in the last ${days} days.`,
  );
}

export async function sync(ctx: Ctx): Promise<void> {
  const outcome = await runSync(ctx);
  if (outcome.status.state !== 'idle') {
    const reason = 'reason' in outcome.status ? outcome.status.reason : outcome.status.state;
    throw new CliError(
      `Sync paused (${reason}). ${outcome.pending} changes wait.`,
      ExitCode.quotaOrPaused,
      'sync_paused',
    );
  }
  emit(
    ctx,
    { ...outcome },
    () =>
      `In sync at revision ${outcome.rev}.${outcome.unreadable ? ` ${outcome.unreadable} items need the current vault key.` : ''}`,
  );
}
