// SPDX-License-Identifier: Apache-2.0
// Profiles and aliases (doc/04-gateway.md, profiles and model aliases): turn the model name a tool sends into the
// routes the router may use. Pure over data the CLI loads from its database.
//
// A requested name resolves, in order, as: `codefree/<profile>` or a profile name; an alias (exact name, then the most
// specific `*` pattern); a model enabled on any connection. Anything else is an error that lists what exists.
import type { FimStyle, ProviderEndpoint } from '@codefree/adapters';
import type { Route, RoutePolicy } from './router.js';
import { GatewayError } from './server/errors.js';
import type { Resolution, RouteResolver, Upstream } from './server/handler.js';
import type { ToolToken } from './server/tokens.js';
import type { Limits, Strategy } from './strategy.js';

export const PROFILE_PREFIX = 'codefree/';

/** Catalog facts about a model on one connection. */
export interface ModelFacts {
  id: string;
  contextWindow: number;
  tools?: boolean;
  vision?: boolean;
  jsonSchema?: boolean;
  /** An embedding model, and its vector size. */
  embedding?: boolean;
  /** It fills in the middle, in the connection's FIM style. */
  fim?: boolean;
  /** A media model: images, speech or transcription. */
  media?: 'image' | 'speech' | 'transcription';
  dimensions?: number;
  quality?: number;
  toolSkill?: number;
  speedHint?: number;
  costPerMTokens?: number;
  limits?: Limits;
  /** Not on the free list: never routed, listed or used as a fallback (ADR-045, R13). */
  paid?: boolean;
  /** The free list's size class (ADR-048). */
  size?: 'frontier' | 'large' | 'medium' | 'small';
}

export interface Connection {
  id: string;
  /** Registry provider id; custom endpoints use their label. */
  provider: string;
  endpoint: ProviderEndpoint;
  /** The provider may train on inputs (data policy from the catalog; unknown counts as "may"). */
  trainsOnInputs?: boolean;
  /** The provider failed the catalog's nightly probe: its routes are skipped until it passes. */
  disabled?: boolean;
  /** How the provider fills in the middle (the manifest's `fim.style`), for its models marked `fim`. */
  fimStyle?: FimStyle;
  /** Custom and local endpoints: checked by the URL guard; `allowPrivate` for ones the user added as local. */
  custom?: { allowPrivate: boolean };
  models: ModelFacts[];
  /** The connection's keys; each decrypts in memory for one call. */
  keys: Array<{ id: string; secret: () => Promise<string | undefined> }>;
}

export interface ProfileFilters {
  privateOnly?: boolean;
  maxCostPerMTokens?: number;
  minContextTokens?: number;
  maxAttempts?: number;
}

export interface Profile {
  name: string;
  /** pinned: the listed models in order (first is primary). auto: the strategy scores the pool. */
  mode: 'pinned' | 'auto';
  strategy?: Strategy;
  filters?: ProfileFilters;
  /** pinned: required. auto: the pool; empty means every enabled model. */
  models: Array<{ model: string; connectionId?: string | null }>;
}

export interface Alias {
  /** An exact name, or a pattern with `*` (e.g. `*sonnet*`). */
  name: string;
  target: { kind: 'profile' | 'model'; name: string };
}

/** How the default route picks models (ADR-048): every free model best first, or the user's list in order. */
export type ModelMode =
  | { kind: 'auto'; strategy?: Strategy }
  | { kind: 'manual'; entries: Array<{ connectionId: string; model: string; on: boolean }> };

export interface ResolverData {
  connections: Connection[];
  profiles: Profile[];
  aliases: Alias[];
  /** Auto when absent. */
  mode?: ModelMode;
  /** The profile name tools are set up with (`coding` unless the settings say otherwise): without a profile of
   * that name, it follows the mode, as does `codefree/auto`. */
  defaultProfile?: string;
}

/** The default route (ADR-048): Auto ranks every free model by size class, then score; Manual keeps the user's order. */
function resolveMode(data: ResolverData): Resolution {
  const mode = data.mode ?? { kind: 'auto' };
  if (mode.kind === 'manual') {
    const upstreams = mode.entries
      .filter((e) => e.on)
      .flatMap((e) => upstreamsFor(data, e.model, e.connectionId));
    if (upstreams.length === 0)
      throw new GatewayError(
        'invalid_request',
        'Manual mode has no free model turned on. Turn one on with `codefree models enable`, or switch to Auto.',
      );
    return { upstreams, policy: { strategy: 'ordered', explore: false } };
  }
  const upstreams = data.connections.flatMap((c) =>
    c.models.filter((m) => !m.paid).flatMap((m) => upstreamsFor(data, m.id, c.id)),
  );
  if (upstreams.length === 0)
    throw new GatewayError('invalid_request', 'No free model is connected yet. Connect a provider first.');
  return { upstreams, policy: { strategy: mode.strategy ?? 'balanced', explore: true, tiered: true } };
}

const isModeName = (data: ResolverData, name: string) =>
  name === 'auto' || name === (data.defaultProfile ?? 'coding');

const globToRegExp = (pattern: string) =>
  new RegExp(
    `^${pattern
      .split('*')
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i',
  );

/** The alias for `name`: an exact match wins; among patterns, the one with the most literal characters. */
export function matchAlias(aliases: readonly Alias[], name: string): Alias | undefined {
  const exact = aliases.find((a) => !a.name.includes('*') && a.name.toLowerCase() === name.toLowerCase());
  if (exact) return exact;
  return aliases
    .filter((a) => a.name.includes('*') && globToRegExp(a.name).test(name))
    .sort((a, b) => b.name.replace(/\*/g, '').length - a.name.replace(/\*/g, '').length)[0];
}

function routeFor(connection: Connection, model: ModelFacts, keyId: string): Route {
  return {
    keyId,
    provider: connection.provider,
    model: model.id,
    contextWindow: model.contextWindow,
    ...(model.tools !== undefined ? { tools: model.tools } : {}),
    ...(model.vision !== undefined ? { vision: model.vision } : {}),
    ...(model.jsonSchema !== undefined ? { jsonSchema: model.jsonSchema } : {}),
    ...(model.embedding ? { embedding: true } : {}),
    ...(model.fim && connection.fimStyle ? { fim: true } : {}),
    ...(model.media ? { media: model.media } : {}),
    ...(model.dimensions !== undefined ? { dimensions: model.dimensions } : {}),
    ...(connection.trainsOnInputs !== undefined ? { trainsOnInputs: connection.trainsOnInputs } : {}),
    ...(connection.disabled ? { disabled: true } : {}),
    ...(model.costPerMTokens !== undefined ? { costPerMTokens: model.costPerMTokens } : {}),
    ...(model.quality !== undefined ? { quality: model.quality } : {}),
    ...(model.toolSkill !== undefined ? { toolSkill: model.toolSkill } : {}),
    ...(model.speedHint !== undefined ? { speedHint: model.speedHint } : {}),
    ...(model.limits !== undefined ? { limits: model.limits } : {}),
    ...(model.size ? { size: model.size } : {}),
  };
}

/** Every (connection, key) that can serve `modelId`, optionally on one connection only. */
function upstreamsFor(data: ResolverData, modelId: string, connectionId?: string | null): Upstream[] {
  const out: Upstream[] = [];
  for (const connection of data.connections) {
    if (connectionId && connection.id !== connectionId) continue;
    const facts = connection.models.find((m) => m.id === modelId);
    if (!facts || facts.paid) continue;
    for (const key of connection.keys) {
      out.push({
        route: routeFor(connection, facts, key.id),
        endpoint: connection.endpoint,
        apiKey: key.secret,
        ...(connection.custom ? { custom: connection.custom } : {}),
        ...(connection.fimStyle ? { fimStyle: connection.fimStyle } : {}),
      });
    }
  }
  return out;
}

function policyFor(profile: Profile): RoutePolicy {
  const f = profile.filters ?? {};
  return {
    strategy: profile.mode === 'pinned' ? 'ordered' : (profile.strategy ?? 'balanced'),
    explore: profile.mode === 'auto',
    ...(f.maxAttempts !== undefined ? { maxAttempts: f.maxAttempts } : {}),
    ...(f.privateOnly !== undefined ? { privateOnly: f.privateOnly } : {}),
    ...(f.maxCostPerMTokens !== undefined ? { maxCostPerMTokens: f.maxCostPerMTokens } : {}),
    ...(f.minContextTokens !== undefined ? { minContextTokens: f.minContextTokens } : {}),
  };
}

function resolveProfile(data: ResolverData, profile: Profile): Resolution {
  const entries =
    profile.models.length > 0
      ? profile.models
      : profile.mode === 'auto'
        ? data.connections.flatMap((c) =>
            c.models.filter((m) => !m.paid).map((m) => ({ model: m.id, connectionId: c.id })),
          )
        : [];
  if (entries.length === 0) {
    throw new GatewayError(
      'invalid_request',
      `Profile '${profile.name}' lists no models. Add one with \`codefree profiles\`.`,
    );
  }
  const upstreams = entries.flatMap((e) => upstreamsFor(data, e.model, e.connectionId));
  if (upstreams.length === 0) {
    const missing = [...new Set(entries.map((e) => e.model))].join(', ');
    throw new GatewayError(
      'invalid_request',
      `Profile '${profile.name}' has no usable model: none of ${missing} is a free model enabled on a connection with a key.`,
    );
  }
  return { upstreams, policy: policyFor(profile) };
}

function resolveModel(data: ResolverData, modelId: string): Resolution | undefined {
  // `provider/model` names one provider's copy, e.g. groq/llama-3.3-70b.
  const slash = modelId.indexOf('/');
  const provider = slash > 0 ? modelId.slice(0, slash) : undefined;
  const direct = upstreamsFor(data, modelId);
  const scoped =
    direct.length === 0 && provider
      ? upstreamsFor(data, modelId.slice(slash + 1)).filter((u) => u.route.provider === provider)
      : [];
  const upstreams = direct.length > 0 ? direct : scoped;
  if (upstreams.length === 0) {
    const bare = provider ? modelId.slice(slash + 1) : modelId;
    const paid = data.connections.some((c) =>
      c.models.some((m) => m.paid && (m.id === modelId || (c.provider === provider && m.id === bare))),
    );
    if (paid) throw paidModel(modelId);
    return undefined;
  }
  return { upstreams, policy: { strategy: 'ordered', explore: false } };
}

/** A request that names a paid model, even one a connection lists: refused, never routed or replaced (R13). */
export const paidModel = (name: string) =>
  new GatewayError(
    'permission',
    `'${name}' is a paid model. Codefree routes only free models: pick one from /v1/models.`,
  );

function unknownName(data: ResolverData, name: string): GatewayError {
  const profiles = data.profiles.map((p) => `${PROFILE_PREFIX}${p.name}`);
  const aliases = data.aliases.map((a) => a.name);
  const known = [...profiles, ...aliases].slice(0, 12).join(', ') || 'none yet (run `codefree setup`)';
  return new GatewayError(
    'not_found',
    `No profile, alias or enabled model is called '${name}'. Available: ${known}.`,
  );
}

/** Resolves a requested model name against the data. */
export function resolveName(data: ResolverData, name: string): Resolution {
  const asProfile = name.startsWith(PROFILE_PREFIX) ? name.slice(PROFILE_PREFIX.length) : name;
  const profile = data.profiles.find((p) => p.name === asProfile);
  if (profile) return resolveProfile(data, profile);
  if (name.startsWith(PROFILE_PREFIX) && isModeName(data, asProfile)) return resolveMode(data);
  if (name.startsWith(PROFILE_PREFIX)) throw unknownName(data, name);

  const alias = matchAlias(data.aliases, name);
  if (alias) {
    if (alias.target.kind === 'profile') {
      const target = data.profiles.find((p) => p.name === alias.target.name);
      if (!target) {
        throw new GatewayError(
          'not_found',
          `Alias '${alias.name}' points to profile '${alias.target.name}', which doesn't exist.`,
        );
      }
      return resolveProfile(data, target);
    }
    const viaAlias = resolveModel(data, alias.target.name);
    if (!viaAlias) {
      throw new GatewayError(
        'not_found',
        `Alias '${alias.name}' points to model '${alias.target.name}', which no connection with a key enables.`,
      );
    }
    return viaAlias;
  }

  const direct = resolveModel(data, name);
  if (direct) return direct;
  throw unknownName(data, name);
}

/** Ids for /v1/models: profiles, then exact aliases, then every enabled model. */
export function modelIds(data: ResolverData): string[] {
  const fallback = data.defaultProfile ?? 'coding';
  const ids = [
    ...data.profiles.map((p) => `${PROFILE_PREFIX}${p.name}`),
    // The default route, when it has a free model to use and no profile of its name stands in for it.
    ...(data.profiles.some((p) => p.name === fallback) ||
    !data.connections.some((c) => c.models.some((m) => !m.paid))
      ? []
      : [`${PROFILE_PREFIX}${fallback}`]),
    ...data.aliases.filter((a) => !a.name.includes('*')).map((a) => a.name),
    ...data.connections.flatMap((c) => c.models.filter((m) => !m.paid).map((m) => m.id)),
  ];
  return [...new Set(ids)];
}

/** A RouteResolver over data that may change (the CLI reloads it after sync). */
export function createResolver(load: () => ResolverData): RouteResolver {
  return {
    resolve: async (model: string, _token: ToolToken) => resolveName(load(), model),
    models: async () => modelIds(load()),
  };
}
