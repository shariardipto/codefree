// SPDX-License-Identifier: Apache-2.0
// deploy/wrangler.jsonc must agree with the code: the rate-limit binding's limit is fixed in the config.
import { fileURLToPath } from 'node:url';
import { DEFAULT_QUOTAS } from '@codefree/shared';
import { expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';
import { PULL_WINDOW_SECONDS } from '../src/http.js';

const config = unstable_readConfig({
  config: fileURLToPath(new URL('../../../deploy/wrangler.jsonc', import.meta.url)),
});

it('the pull rate-limit binding matches DEFAULT_QUOTAS', () => {
  const binding = config.ratelimits?.find((r) => r.name === 'RL_PULL');
  expect(binding?.simple).toEqual({
    limit: DEFAULT_QUOTAS.pullsPerUserPerMinute,
    period: PULL_WINDOW_SECONDS,
  });
});

it('runs the daily housekeeping job', () => {
  expect(config.triggers.crons).toEqual(['17 3 * * *']);
});
