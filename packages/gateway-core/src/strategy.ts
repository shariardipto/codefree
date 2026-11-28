// SPDX-License-Identifier: Apache-2.0
// Scoring for `auto` profiles (doc/04-gateway.md, profiles). Each route gets four features in [0, 1], and a
// strategy is a set of weights over them:
//   quality      the catalog's benchmark score; for requests with tools, averaged with the measured
//                tool-calling skill
//   speed        expected seconds to answer this request, from observed latency (or the catalog's hint)
//   reliability  recent success rate under a Beta prior. With exploration on it is sampled (Thompson sampling),
//                so new and recovering routes keep getting some traffic; otherwise its mean is used
//   headroom     distance from the key's published limits; it reaches 0 as usage reaches a limit
// The `ordered` strategy doesn't score: it keeps the profile's order (pinned models and explicit fallbacks).
import type { Latency, Outcomes, Usage } from './health.js';

export interface Weights {
  quality: number;
  speed: number;
  reliability: number;
  headroom: number;
}
export type Features = Weights;

export type StrategyName = 'ordered' | 'balanced' | 'quality' | 'speed' | 'reliability';
/** A named strategy, or custom weights. */
export type Strategy = StrategyName | Weights;

export const STRATEGY_WEIGHTS: Readonly<Record<Exclude<StrategyName, 'ordered'>, Weights>> = {
  balanced: { quality: 0.35, speed: 0.2, reliability: 0.3, headroom: 0.15 },
  quality: { quality: 0.65, speed: 0.05, reliability: 0.2, headroom: 0.1 },
  speed: { quality: 0.15, speed: 0.55, reliability: 0.2, headroom: 0.1 },
  reliability: { quality: 0.15, speed: 0.1, reliability: 0.6, headroom: 0.15 },
};

/** A value in [0, 1): Math.random, or a seeded generator in tests. */
export type Random = () => number;

/** Used for a feature with nothing to go on. */
export const NEUTRAL = 0.5;
/** Beta prior for reliability: an optimistic 3 successes to 1 failure, so untried routes get tried. */
export const PRIOR_SUCCESSES = 3;
export const PRIOR_FAILURES = 1;
/** An answer expected to take this long scores 0.5 on speed. */
export const SPEED_REFERENCE_SECONDS = 4;
/** Usage below this share of a limit costs no headroom. */
export const HEADROOM_RAMP_START = 0.7;

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : NEUTRAL);

/** Custom weights must be non-negative with a positive sum; the result sums to 1. */
export function weightsFor(strategy: Exclude<Strategy, 'ordered'>): Weights {
  const w = typeof strategy === 'string' ? STRATEGY_WEIGHTS[strategy] : strategy;
  const values = [w.quality, w.speed, w.reliability, w.headroom];
  const sum = values.reduce((a, b) => a + b, 0);
  if (values.some((v) => !Number.isFinite(v) || v < 0) || !(sum > 0)) {
    throw new RangeError('Strategy weights must be non-negative numbers with a positive sum');
  }
  return {
    quality: w.quality / sum,
    speed: w.speed / sum,
    reliability: w.reliability / sum,
    headroom: w.headroom / sum,
  };
}

export function qualityFeature(
  quality: number | undefined,
  toolSkill: number | undefined,
  usesTools: boolean,
): number {
  const base = quality === undefined ? NEUTRAL : clamp01(quality);
  if (!usesTools || toolSkill === undefined) return base;
  return (base + clamp01(toolSkill)) / 2;
}

/** Seconds until the whole answer has arrived, or undefined without observations. */
export function expectedSeconds(latency: Latency, outputTokens: number): number | undefined {
  const { ttftMs, tokensPerSecond } = latency;
  if (ttftMs === undefined && tokensPerSecond === undefined) return undefined;
  const firstToken = (ttftMs ?? 0) / 1000;
  const generation = tokensPerSecond ? Math.max(0, outputTokens) / tokensPerSecond : 0;
  return firstToken + generation;
}

export function speedFeature(latency: Latency, outputTokens: number, hint?: number): number {
  const seconds = expectedSeconds(latency, outputTokens);
  if (seconds === undefined) return hint === undefined ? NEUTRAL : clamp01(hint);
  return SPEED_REFERENCE_SECONDS / (SPEED_REFERENCE_SECONDS + seconds);
}

export function reliabilityPosterior(outcomes: Outcomes): { alpha: number; beta: number } {
  return { alpha: PRIOR_SUCCESSES + outcomes.successes, beta: PRIOR_FAILURES + outcomes.failures };
}

export function reliabilityMean(outcomes: Outcomes): number {
  const { alpha, beta } = reliabilityPosterior(outcomes);
  return alpha / (alpha + beta);
}

export function reliabilityFeature(outcomes: Outcomes, explore: boolean, random: Random): number {
  const { alpha, beta } = reliabilityPosterior(outcomes);
  return explore ? sampleBeta(alpha, beta, random) : alpha / (alpha + beta);
}

export interface Limits {
  /** Requests per minute. */
  rpm?: number;
  /** Requests per day. */
  rpd?: number;
  /** Tokens per minute. */
  tpm?: number;
}

/**
 * The largest share of any known limit that this request would use up, counting the request itself.
 * Above 1 the route is at its limit. 0 when no limits are known.
 */
export function utilisation(usage: Usage, limits: Limits | undefined, requestTokens: number): number {
  if (!limits) return 0;
  const shares: number[] = [];
  if (limits.rpm) shares.push((usage.minute.requests + 1) / limits.rpm);
  if (limits.rpd) shares.push((usage.day.requests + 1) / limits.rpd);
  if (limits.tpm) shares.push((usage.minute.tokens + Math.max(0, requestTokens)) / limits.tpm);
  return shares.length === 0 ? 0 : Math.max(...shares);
}

export function headroomFeature(share: number): number {
  if (share <= HEADROOM_RAMP_START) return 1;
  return clamp01((1 - share) / (1 - HEADROOM_RAMP_START));
}

export function scoreOf(features: Features, weights: Weights): number {
  return (
    weights.quality * features.quality +
    weights.speed * features.speed +
    weights.reliability * features.reliability +
    weights.headroom * features.headroom
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Sampling

/** Standard normal, by the Box–Muller transform. */
function sampleNormal(random: Random): number {
  const u = 1 - random(); // (0, 1], keeps log() finite
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** Gamma(shape, 1), by Marsaglia and Tsang's method; shapes below 1 use the boost Gamma(shape + 1) · U^(1/shape). */
function sampleGamma(shape: number, random: Random): number {
  if (shape < 1) return sampleGamma(shape + 1, random) * (1 - random()) ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = sampleNormal(random);
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    const u = 1 - random();
    if (Math.log(u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}

/** Beta(alpha, beta) as X / (X + Y) with X ~ Gamma(alpha) and Y ~ Gamma(beta). */
export function sampleBeta(alpha: number, beta: number, random: Random): number {
  const x = sampleGamma(alpha, random);
  const y = sampleGamma(beta, random);
  return x + y === 0 ? NEUTRAL : x / (x + y);
}
