// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  headroomFeature,
  NEUTRAL,
  qualityFeature,
  reliabilityFeature,
  reliabilityMean,
  STRATEGY_WEIGHTS,
  sampleBeta,
  speedFeature,
  utilisation,
  weightsFor,
} from '../src/strategy.js';
import { seeded } from './seeded.js';

const idle = { minute: { requests: 0, tokens: 0 }, day: { requests: 0, tokens: 0 } };

describe('weights', () => {
  it('every named strategy sums to 1', () => {
    for (const w of Object.values(STRATEGY_WEIGHTS)) {
      expect(w.quality + w.speed + w.reliability + w.headroom).toBeCloseTo(1);
    }
  });

  it('normalises custom weights and rejects unusable ones', () => {
    expect(weightsFor({ quality: 2, speed: 2, reliability: 0, headroom: 0 })).toEqual({
      quality: 0.5,
      speed: 0.5,
      reliability: 0,
      headroom: 0,
    });
    expect(() => weightsFor({ quality: 0, speed: 0, reliability: 0, headroom: 0 })).toThrow(RangeError);
    expect(() => weightsFor({ quality: -1, speed: 2, reliability: 0, headroom: 0 })).toThrow(RangeError);
  });
});

describe('features', () => {
  it('quality blends in tool-calling skill only for requests with tools', () => {
    expect(qualityFeature(0.8, 0.2, false)).toBe(0.8);
    expect(qualityFeature(0.8, 0.2, true)).toBeCloseTo(0.5);
    expect(qualityFeature(undefined, undefined, true)).toBe(NEUTRAL);
    expect(qualityFeature(7, undefined, false)).toBe(1);
  });

  it('speed falls as the expected answer time grows, and uses the hint before any observation', () => {
    const fast = speedFeature({ ttftMs: 300, tokensPerSecond: 200 }, 500);
    const slow = speedFeature({ ttftMs: 2000, tokensPerSecond: 20 }, 500);
    expect(fast).toBeGreaterThan(slow);
    expect(speedFeature({ ttftMs: 4000 }, 0)).toBeCloseTo(0.5);
    expect(speedFeature({}, 500, 0.9)).toBe(0.9);
    expect(speedFeature({}, 500)).toBe(NEUTRAL);
  });

  it('reliability starts optimistic and follows the record', () => {
    expect(reliabilityMean({ successes: 0, failures: 0 })).toBe(0.75);
    expect(reliabilityMean({ successes: 0, failures: 6 })).toBe(0.3);
    expect(reliabilityFeature({ successes: 16, failures: 0 }, false, Math.random)).toBe(0.95);
  });

  it('headroom is free below 70% of a limit, then falls to 0 at the limit', () => {
    expect(utilisation(idle, undefined, 10_000)).toBe(0);
    expect(utilisation({ ...idle, minute: { requests: 6, tokens: 0 } }, { rpm: 10 }, 0)).toBeCloseTo(0.7);
    expect(utilisation(idle, { rpm: 100, tpm: 1_000 }, 900)).toBeCloseTo(0.9);
    expect(utilisation({ ...idle, day: { requests: 99, tokens: 0 } }, { rpd: 100 }, 0)).toBe(1);
    expect(headroomFeature(0.7)).toBe(1);
    expect(headroomFeature(0.85)).toBeCloseTo(0.5);
    expect(headroomFeature(1)).toBe(0);
  });
});

describe('sampleBeta', () => {
  it.each([
    [4, 1],
    [2, 8],
    [0.5, 0.5],
    [30, 30],
  ])('Beta(%d, %d) samples stay in [0, 1] with the right mean', (alpha, beta) => {
    const random = seeded(alpha * 1000 + beta);
    let sum = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) {
      const x = sampleBeta(alpha, beta, random);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      sum += x;
    }
    expect(sum / n).toBeCloseTo(alpha / (alpha + beta), 1);
  });
});
