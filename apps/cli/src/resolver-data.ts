// SPDX-License-Identifier: Apache-2.0
// Builds the gateway's ResolverData from the projection: connections with their keys, profiles and aliases.

import type { AuthSpec, ProviderEndpoint } from '@codefree/adapters';
import {
  type Catalog,
  type CatalogProvider,
  catalogProvider,
  freeStatus,
  isDisabled,
  type ToolCallingStatus,
} from '@codefree/catalog';
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import type { Connection, ModelFacts, ResolverData } from '@codefree/gateway-core';
import { PROVIDERS, type ProviderInfo } from '@codefree/registry';
import type { Settings } from '@codefree/sync';
import { asc, gte } from 'drizzle-orm';
import { pendingMarks } from './free-marks.js';
import { credentialSecret, type ModelEntry } from './items.js';
import { getMeta } from './local.js';
import type { ItemKeys } from './local-key.js';
import { isLocalProvider, localProviders } from './manifests.js';

/** A provider from the registry, else one added on this device (`added`: manifests.ts, localProviders). */
export const providerInfo = (id: string, added: readonly ProviderInfo[] = []) =>
  PROVIDERS.find((p) => p.id === id) ?? added.find((p) => p.id === id);

/**
 * The endpoint for a connection: the registry's (or a local manifest's), with the connection's URL override. A
 * connection made from a manifest this device doesn't have is an OpenAI-compatible URL, like a custom one.
 */
export function endpointFor(
  providerId: string,
  baseUrl: string | null,
  added: readonly ProviderInfo[] = [],
): ProviderEndpoint | undefined {
  const info = providerInfo(providerId, added);
  if (info) {
    return {
      protocol: info.protocol,
      baseUrl: baseUrl ?? info.baseUrl,
      auth: info.auth as AuthSpec,
      quirks: info.quirks as ProviderEndpoint['quirks'],
    };
  }
  return baseUrl ? { protocol: 'openai-chat', baseUrl, auth: { type: 'bearer' } } : undefined;
}

/** The weekly probe's word on a model's tool calling (ADR-028), as the router weighs it. */
const TOOL_SKILL: Readonly<Record<ToolCallingStatus, number>> = { verified: 1, recovered: 0.6, broken: 0 };

/**
 * A connection's model facts, with the catalog's latest tool-calling result: a model whose tool calling is broken
 * isn't offered for requests with tools, and verified ones rank first.
 */
const factsOf = (m: ModelEntry, probed?: ToolCallingStatus): ModelFacts => ({
  id: m.id,
  contextWindow: m.context_window,
  ...(m.tools !== undefined ? { tools: m.tools && probed !== 'broken' } : {}),
  ...(probed && m.tools ? { toolSkill: TOOL_SKILL[probed] } : {}),
  ...(m.vision !== undefined ? { vision: m.vision } : {}),
  ...(m.embedding ? { embedding: true } : {}),
  ...(m.dimensions !== undefined ? { dimensions: m.dimensions } : {}),
});

const markPaid = (free: boolean, facts: ModelFacts, size?: ModelFacts['size']): ModelFacts =>
  free ? (size ? { ...facts, size } : facts) : { ...facts, paid: true };

/** A media model, as the provider's manifest names it (images, speech or transcription). */
const withMedia = (
  media: ReadonlyArray<{ id: string; kind: NonNullable<ModelFacts['media']> }> | undefined,
  facts: ModelFacts,
): ModelFacts => {
  const kind = media?.find((m) => m.id === facts.id)?.kind;
  return kind ? { ...facts, media: kind } : facts;
};

/** A model that fills in the middle: every model of a FIM provider, or the ones its manifest names. */
const withFim = (fim: { models?: string[] } | undefined, facts: ModelFacts): ModelFacts =>
  fim && (!fim.models || fim.models.includes(facts.id)) ? { ...facts, fim: true } : facts;

/**
 * Whether the free list makes a model free (ADR-045): the catalog's mark for a model it knows, else the provider's
 * rule applied to the id. Without the catalog nothing counts as free, since nothing says so (R13).
 */
export function freeKind(provider: CatalogProvider | undefined, id: string): 'model' | 'plan' | undefined {
  if (!provider) return undefined;
  const known = provider.models.find((m) => m.id === id);
  if (known) return known.free;
  return freeStatus(provider.free, { id })?.kind;
}

export const isFreeModel = (provider: CatalogProvider | undefined, id: string): boolean =>
  freeKind(provider, id) !== undefined;

/** The free list's size class for a model (ADR-048): the catalog's, else from its provider's rule. */
const sizeOf = (provider: CatalogProvider | undefined, id: string) =>
  provider?.models.find((m) => m.id === id)?.size ??
  (provider ? freeStatus(provider.free, { id })?.size : undefined);

export async function loadResolverData(
  db: ClientDb,
  keys: ItemKeys | undefined,
  catalog: Catalog | null = null,
): Promise<ResolverData> {
  const connections = await db.select().from(c.connection);
  const credentials = await db.select().from(c.credential);
  const profiles = await db.select().from(c.profile);
  const profileModels = await db.select().from(c.profileModel).orderBy(asc(c.profileModel.position));
  const aliases = await db.select().from(c.modelAlias);
  const added = await localProviders(db);
  // Models a provider answered "needs a paid plan" for: from the settings, and marked here since (free-marks.ts).
  // Monthly caps per key (ADR-046), counted on this device: this month's requests and tokens by key.
  const doc = (await getMeta<{ settings: Settings }>(db, 'settings'))?.settings;
  const monthStart = Date.parse(`${new Date().toISOString().slice(0, 7)}-01T00:00:00Z`);
  const used = new Map<string, { requests: number; tokens: number }>();
  if (doc?.connections.some((x) => x.caps))
    for (const row of await db.select().from(c.usageLog).where(gte(c.usageLog.at, monthStart))) {
      if (!row.keyId) continue;
      const u = used.get(row.keyId) ?? { requests: 0, tokens: 0 };
      u.requests += 1;
      u.tokens += (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
      used.set(row.keyId, u);
    }
  const marked = (await pendingMarks(db)).flatMap((m) =>
    m.op === 'mark_paid_model' ? [`${m.id} ${m.model}`] : [],
  );

  const resolved: Connection[] = [];
  for (const conn of connections) {
    const endpoint = endpointFor(conn.providerId ?? 'custom', conn.baseUrl, added);
    if (!endpoint) continue;
    const info = providerInfo(conn.providerId ?? '', added);
    const discovery = (conn.discovery ?? {}) as {
      models?: ModelEntry[];
      local?: boolean;
      enabled?: boolean;
      paid_models?: string[];
    };
    const paidHere = (id: string) =>
      discovery.paid_models?.includes(id) === true || marked.includes(`${conn.id} ${id}`);
    if (discovery.enabled === false) continue; // turned off in the settings
    const local = discovery.local === true || info?.local === true;
    const mine = credentials.filter((cr) => cr.connectionId === conn.id);
    const listedEarly = catalogProvider(catalog, conn.providerId ?? '');
    // A provider the free list marks keyless serves its free models without a key (ADR-046).
    const keyless =
      endpoint.auth.type === 'none' || (listedEarly?.free?.keyless === true && mine.length === 0);
    // The user's own servers and URLs aren't on the free list; they bill nobody through Codefree.
    const own = !info || local || isLocalProvider(info);
    const listed = listedEarly;
    const keySet: Connection['keys'] = keyless
      ? [{ id: `${conn.id}:none`, secret: async () => undefined }]
      : keys
        ? mine.map((cr) => ({ id: cr.id, secret: () => credentialSecret(keys, cr.id, cr.secretEnc) }))
        : [];
    const caps = doc?.connections.find((x) => x.id === conn.id)?.caps;
    const underCaps = (keyId: string) => {
      const u = used.get(keyId);
      if (!caps || !u) return true;
      return (
        (caps.requests_per_month === undefined || u.requests < caps.requests_per_month) &&
        (caps.tokens_per_month === undefined || u.tokens < caps.tokens_per_month)
      );
    };
    resolved.push({
      id: conn.id,
      provider: conn.providerId && info ? conn.providerId : conn.label,
      endpoint,
      ...(info?.trainsOnInputs !== undefined ? { trainsOnInputs: info.trainsOnInputs } : {}),
      ...(info?.fim ? { fimStyle: info.fim.style } : {}),
      // The catalog's nightly probe: a provider that failed it is skipped until it passes.
      ...(isDisabled(catalogProvider(catalog, conn.providerId ?? '') ?? {}) ? { disabled: true } : {}),
      // Registry providers are trusted URLs; custom, local and manifest-added ones go through the URL guard.
      ...(own ? { custom: { allowPrivate: local } } : {}),
      models: (discovery.models ?? []).map((m) =>
        markPaid(
          !paidHere(m.id) && (own || isFreeModel(listed, m.id)),
          withMedia(
            info?.mediaModels,
            withFim(
              info?.fim,
              factsOf(m, listed?.models.find((known) => known.id === m.id)?.tool_calling?.status),
            ),
          ),
          sizeOf(listed, m.id),
        ),
      ),
      keys: keySet.filter((k) => underCaps(k.id)),
    });
  }

  // The model mode and the default profile's name, from the settings document (ADR-048).
  const preferred = doc?.preferences.default_profile;
  return {
    ...(doc?.routing
      ? {
          mode:
            doc.routing.mode === 'manual'
              ? {
                  kind: 'manual' as const,
                  entries: doc.routing.manual.map((e) => ({
                    connectionId: e.connection_id,
                    model: e.model,
                    on: e.on,
                  })),
                }
              : {
                  kind: 'auto' as const,
                  ...(doc.routing.strategy ? { strategy: doc.routing.strategy } : {}),
                },
        }
      : {}),
    ...(typeof preferred === 'string' ? { defaultProfile: preferred } : {}),
    connections: resolved,
    profiles: profiles.map((p) => ({
      name: p.name,
      mode: p.mode,
      ...(p.strategy ? { strategy: p.strategy as never } : {}),
      ...(p.filters ? { filters: p.filters as never } : {}),
      models: profileModels
        .filter((m) => m.profileId === p.id)
        .map((m) => ({ model: m.model, connectionId: m.connectionId })),
    })),
    aliases: aliases.map((a) => ({ name: a.name, target: { kind: a.targetKind, name: a.target } })),
  };
}
