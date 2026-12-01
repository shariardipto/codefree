// SPDX-License-Identifier: Apache-2.0
// The router (doc/04-gateway.md, pipeline step 4).
//   planRoute()  pure: drops the routes that can't serve the request (and says why), orders the rest
//   runRoute()   tries them in order, records every outcome in the health store, fails over when it can help
//   routeRequest() both, for callers that don't need to look at the plan
import { cleanErrorMessage, type FailureKind, isFailureKind, worthRetryingElsewhere } from '@codefree/shared';
import { contextNeeded } from './context.js';
import type { HealthStore, HealthView, RouteRef } from './health.js';
import {
  type Features,
  headroomFeature,
  type Limits,
  qualityFeature,
  type Random,
  reliabilityFeature,
  reliabilityMean,
  type Strategy,
  scoreOf,
  speedFeature,
  utilisation,
  weightsFor,
} from './strategy.js';

export const DEFAULT_MAX_ATTEMPTS = 8;
export const MAX_ATTEMPTS_LIMIT = 20;

/** One key serving one model, with the catalog's facts about it. */
export interface Route extends RouteRef {
  provider: string;
  contextWindow: number;
  tools?: boolean;
  vision?: boolean;
  /** Structured output that follows a JSON schema. */
  jsonSchema?: boolean;
  /** The provider failed the catalog's nightly probe (doc/04-gateway.md, catalog): skipped until it passes. */
  disabled?: boolean;
  /** An embedding model: it serves /v1/embeddings and nothing else. */
  embedding?: boolean;
  /** It fills in the middle (/v1/completions with a suffix). */
  fim?: boolean;
  /** A media model: it makes images, speaks or transcribes, and serves nothing else. */
  media?: 'image' | 'speech' | 'transcription';
  /** An embedding model's vector size. */
  dimensions?: number;
  /** The provider may train on inputs (doc/04: private profiles exclude these). */
  trainsOnInputs?: boolean;
  /** Blended USD per million tokens; 0 for free tiers. */
  costPerMTokens?: number;
  /** Catalog benchmark score in [0, 1]. */
  quality?: number;
  /** Measured tool-calling skill in [0, 1]. */
  toolSkill?: number;
  /** Catalog speed hint in [0, 1], used until latency has been observed. */
  speedHint?: number;
  limits?: Limits;
  /** The free list's size class: Auto mode ranks by it first (ADR-048). */
  size?: 'frontier' | 'large' | 'medium' | 'small';
}

const SIZE_RANK: Readonly<Record<NonNullable<Route['size']>, number>> = {
  frontier: 0,
  large: 1,
  medium: 2,
  small: 3,
};

export interface RouteRequest {
  /** Estimated input tokens. */
  inputTokens: number;
  maxOutputTokens: number;
  tools?: boolean;
  vision?: boolean;
  jsonSchema?: boolean;
  /** An embeddings request: only embedding models fit it, and they fit nothing else. */
  embedding?: boolean;
  /** A fill-in-the-middle request: only FIM models fit it. */
  fim?: boolean;
  /** A media request: only media models of that kind fit it. */
  media?: 'image' | 'speech' | 'transcription';
}

export interface RoutePolicy {
  /** Auto mode (ADR-048): rank by size class first, best first, then by the strategy's score. */
  tiered?: boolean;
  strategy?: Strategy;
  /** Default 8, at most 20. */
  maxAttempts?: number;
  /** Sample reliability instead of using its mean (default true). Off makes ordering deterministic. */
  explore?: boolean;
  /** Exclude providers that may train on inputs. */
  privateOnly?: boolean;
  maxCostPerMTokens?: number;
  /** The profile's minimum context window, on top of what the request needs. */
  minContextTokens?: number;
}

export type ExclusionReason =
  | 'disabled'
  | 'embedding'
  | 'not_embedding'
  | 'not_fim'
  | 'media'
  | 'not_image'
  | 'not_speech'
  | 'not_transcription'
  | 'tools'
  | 'vision'
  | 'json_schema'
  | 'data_policy'
  | 'budget'
  | 'context'
  | 'cooling_down'
  | 'at_limit';

export interface Exclusion {
  route: Route;
  reason: ExclusionReason;
}

export interface RoutePlan {
  /** Usable routes, best first. */
  routes: Route[];
  excluded: Exclusion[];
  /** The context window a route needs for this request. */
  contextNeeded: number;
}

export interface PlanContext {
  now: number;
  random?: Random;
}

function exclusionFor(
  route: Route,
  request: RouteRequest,
  policy: RoutePolicy,
  need: number,
): ExclusionReason | undefined {
  if (route.disabled) return 'disabled';
  if (request.embedding && !route.embedding) return 'not_embedding';
  if (!request.embedding && route.embedding) return 'embedding';
  if (request.fim && !route.fim) return 'not_fim';
  if (request.media && route.media !== request.media) return `not_${request.media}`;
  if (!request.media && route.media) return 'media';
  if (request.tools && !route.tools) return 'tools';
  if (request.vision && !route.vision) return 'vision';
  if (request.jsonSchema && !route.jsonSchema) return 'json_schema';
  if (policy.privateOnly && route.trainsOnInputs !== false) return 'data_policy';
  if (
    policy.maxCostPerMTokens !== undefined &&
    (route.costPerMTokens ?? Number.POSITIVE_INFINITY) > policy.maxCostPerMTokens
  ) {
    return 'budget';
  }
  if (route.contextWindow < need) return 'context';
  return undefined;
}

/** A route is clearly unhealthy once failures dominate its recent history. `ordered` moves these to the back. */
const UNHEALTHY_MEAN = 0.5;
const UNHEALTHY_MIN_FAILURES = 2;

export function planRoute(
  routes: readonly Route[],
  request: RouteRequest,
  policy: RoutePolicy,
  health: HealthView,
  context: PlanContext,
): RoutePlan {
  const { now } = context;
  const random = context.random ?? Math.random;
  const need = contextNeeded(request.inputTokens, request.maxOutputTokens, policy.minContextTokens ?? 0);
  const requestTokens = Math.ceil(request.inputTokens) + request.maxOutputTokens;
  const excluded: Exclusion[] = [];
  const usable: Array<{ route: Route; index: number; share: number }> = [];

  routes.forEach((route, index) => {
    let reason = exclusionFor(route, request, policy, need);
    let share = 0;
    if (!reason && health.availableAt(route, now) > now) reason = 'cooling_down';
    if (!reason) {
      share = utilisation(health.usage(route, now), route.limits, requestTokens);
      if (share > 1) reason = 'at_limit';
    }
    if (reason) excluded.push({ route, reason });
    else usable.push({ route, index, share });
  });

  const strategy = policy.strategy ?? 'balanced';
  if (strategy === 'ordered') {
    const healthy = (route: Route) => {
      const outcomes = health.outcomes(route, now);
      return outcomes.failures < UNHEALTHY_MIN_FAILURES || reliabilityMean(outcomes) >= UNHEALTHY_MEAN;
    };
    const ordered = [...usable.filter((u) => healthy(u.route)), ...usable.filter((u) => !healthy(u.route))];
    return { routes: ordered.map((u) => u.route), excluded, contextNeeded: need };
  }

  const weights = weightsFor(strategy);
  const explore = policy.explore ?? true;
  const scored = usable.map((u) => {
    const features: Features = {
      quality: qualityFeature(u.route.quality, u.route.toolSkill, request.tools === true),
      speed: speedFeature(health.latency(u.route), request.maxOutputTokens, u.route.speedHint),
      reliability: reliabilityFeature(health.outcomes(u.route, now), explore, random),
      headroom: headroomFeature(u.share),
    };
    return { ...u, score: scoreOf(features, weights) };
  });
  const tier = (route: Route) => (policy.tiered ? SIZE_RANK[route.size ?? 'medium'] : 0);
  scored.sort((a, b) => tier(a.route) - tier(b.route) || b.score - a.score || a.index - b.index);
  return { routes: scored.map((s) => s.route), excluded, contextNeeded: need };
}

// ---------------------------------------------------------------------------------------------------------------
// Errors

const GAP_WORDING: Readonly<Record<ExclusionReason, readonly [one: string, many: string]>> = {
  disabled: ['is disabled by the nightly probe', 'are disabled by the nightly probe'],
  embedding: ['is an embedding model', 'are embedding models'],
  not_embedding: ['is not an embedding model', 'are not embedding models'],
  not_fim: ["can't fill in the middle", "can't fill in the middle"],
  media: ['is a media model', 'are media models'],
  not_image: ["doesn't make images", "don't make images"],
  not_speech: ["doesn't speak", "don't speak"],
  not_transcription: ["doesn't transcribe", "don't transcribe"],
  tools: ['lacks tool calling', 'lack tool calling'],
  vision: ['lacks image input', 'lack image input'],
  json_schema: ['lacks JSON-schema output', 'lack JSON-schema output'],
  data_policy: ['may train on inputs', 'may train on inputs'],
  budget: ['costs more than the budget', 'cost more than the budget'],
  context: ['has too little context', 'have too little context'],
  cooling_down: [
    'is cooling down after errors or rate limits',
    'are cooling down after errors or rate limits',
  ],
  at_limit: ['is at its usage limit', 'are at their usage limits'],
};

/** "No route fits this request: 2 lack tool calling; 1 has too little context (it needs 140,000 tokens)." */
export function describeGaps(plan: RoutePlan): string {
  if (plan.excluded.length === 0) return 'No routes are configured for this request.';
  const counts = new Map<ExclusionReason, number>();
  for (const { reason } of plan.excluded) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const parts = [...counts].map(([reason, n]) => {
    const [one, many] = GAP_WORDING[reason];
    const extra =
      reason === 'context' ? ` (it needs ${plan.contextNeeded.toLocaleString('en-US')} tokens)` : '';
    return `${n} ${n === 1 ? one : many}${extra}`;
  });
  return `No route fits this request: ${parts.join('; ')}.`;
}

/** Nothing could serve the request. It names the gap instead of silently downgrading (doc/04). */
export class NoRouteError extends Error {
  override readonly name = 'NoRouteError';
  readonly excluded: readonly Exclusion[];
  readonly contextNeeded: number;
  constructor(plan: RoutePlan) {
    super(describeGaps(plan));
    this.excluded = plan.excluded;
    this.contextNeeded = plan.contextNeeded;
  }
}

export interface AttemptLog {
  route: Route;
  /** Absent on success. */
  kind?: FailureKind;
  message?: string;
  ms: number;
  /** A stream's time to its first token. */
  ttftMs?: number;
}

/** Every attempt failed, or one failed in a way no other route can fix (then `cause` is that error). */
export class RouteFailedError extends Error {
  override readonly name = 'RouteFailedError';
  readonly attempts: readonly AttemptLog[];
  readonly kind: FailureKind | undefined;
  constructor(attempts: readonly AttemptLog[], cause?: unknown) {
    const tried = attempts.map((a) => `${a.route.provider}/${a.route.model} (${a.kind ?? 'ok'})`).join(', ');
    super(
      attempts.length === 0
        ? 'No route could be tried: every candidate was cooling down.'
        : `${attempts.length} ${attempts.length === 1 ? 'attempt' : 'attempts'} failed: ${tried}.`,
      cause === undefined ? undefined : { cause },
    );
    this.attempts = attempts;
    this.kind = attempts.at(-1)?.kind;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Attempts

export interface Classified {
  kind: FailureKind;
  retryAfterMs?: number;
}

/** Reads errors that carry `kind` and `retryAfterMs` (as adapter errors do); anything else is 'unknown'. */
export function classifyError(error: unknown): Classified {
  const e = error as { kind?: unknown; retryAfterMs?: unknown } | null;
  if (e && typeof e === 'object' && isFailureKind(e.kind)) {
    return typeof e.retryAfterMs === 'number'
      ? { kind: e.kind, retryAfterMs: e.retryAfterMs }
      : { kind: e.kind };
  }
  return { kind: 'unknown' };
}

export interface AttemptResult<T> {
  value: T;
  ttftMs?: number;
  tokensPerSecond?: number;
  outputTokens?: number;
}

export interface RunOptions<T> {
  attempt: (route: Route) => Promise<AttemptResult<T>>;
  health: HealthStore;
  now?: () => number;
  classify?: (error: unknown) => Classified;
  /** The client's signal: once aborted, routing stops and the failure isn't held against the route. */
  signal?: AbortSignal;
}

export interface RouteSuccess<T> {
  value: T;
  route: Route;
  /** Every attempt in order; the last one succeeded. */
  attempts: AttemptLog[];
}

const attemptLimit = (requested: number | undefined): number =>
  Math.min(MAX_ATTEMPTS_LIMIT, Math.max(1, Math.floor(requested ?? DEFAULT_MAX_ATTEMPTS)));

export async function runRoute<T>(
  plan: RoutePlan,
  request: RouteRequest,
  policy: RoutePolicy,
  options: RunOptions<T>,
): Promise<RouteSuccess<T>> {
  if (plan.routes.length === 0) throw new NoRouteError(plan);
  const { attempt, health, signal } = options;
  const now = options.now ?? Date.now;
  const classify = options.classify ?? classifyError;
  const limit = attemptLimit(policy.maxAttempts);
  const attempts: AttemptLog[] = [];
  /** Context windows at or below this already overflowed in this request. */
  let overflowedAt = 0;

  for (const route of plan.routes) {
    if (attempts.length >= limit) break;
    if (route.contextWindow <= overflowedAt) continue;
    const start = now();
    if (health.availableAt(route, start) > start) continue; // parked by an earlier attempt, e.g. a key-wide auth failure
    health.recordRequest(route, request.inputTokens, start);
    try {
      const result = await attempt(route);
      const end = now();
      health.recordSuccess(route, result, end);
      attempts.push({
        route,
        ms: end - start,
        ...(result.ttftMs !== undefined ? { ttftMs: result.ttftMs } : {}),
      });
      return { value: result.value, route, attempts };
    } catch (error) {
      const end = now();
      if (signal?.aborted) throw error;
      const { kind, retryAfterMs } = classify(error);
      health.recordFailure(route, kind, end, retryAfterMs);
      const message = cleanErrorMessage(error instanceof Error ? error.message : String(error));
      attempts.push({ route, kind, message, ms: end - start });
      if (kind === 'context_overflow') overflowedAt = Math.max(overflowedAt, route.contextWindow);
      if (!worthRetryingElsewhere(kind)) throw new RouteFailedError(attempts, error);
    }
  }
  throw new RouteFailedError(attempts);
}

/** planRoute() then runRoute(), on the store's current state. */
export async function routeRequest<T>(
  routes: readonly Route[],
  request: RouteRequest,
  policy: RoutePolicy,
  options: RunOptions<T> & { random?: Random },
): Promise<RouteSuccess<T>> {
  const now = options.now ?? Date.now;
  const plan = planRoute(routes, request, policy, options.health, {
    now: now(),
    ...(options.random ? { random: options.random } : {}),
  });
  return runRoute(plan, request, policy, options);
}
