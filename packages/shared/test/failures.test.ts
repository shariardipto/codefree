// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { FAILURE_KINDS, isFailureKind, worthRetryingElsewhere } from '../src/index.js';

describe('failure kinds', () => {
  it('only request-level failures stay failed on another route', () => {
    const final = FAILURE_KINDS.filter((k) => !worthRetryingElsewhere(k));
    expect(final.sort()).toEqual(['content_filtered', 'invalid_request']);
  });

  it('recognises its own kinds only', () => {
    expect(isFailureKind('rate_limited')).toBe(true);
    expect(isFailureKind('rate_limit')).toBe(false);
    expect(isFailureKind(undefined)).toBe(false);
  });
});
