// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach } from 'vitest';
import { createApp } from '../src/app.js';
import { createNodeDeps } from '../src/node.js';
import { accountSuite } from './account.suite.js';
import { apiSuite, type Harness, ORIGIN } from './api.suite.js';

let deps: ReturnType<typeof createNodeDeps>;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  deps = createNodeDeps({
    dbPath: ':memory:',
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: ORIGIN,
    google: { clientId: 'test-google-id', clientSecret: 'test-google-secret' },
    github: { clientId: 'test-github-id', clientSecret: 'test-github-secret' },
  });
  app = createApp(() => deps);
});
afterEach(() => deps.close());

const harness = (): Harness => ({ fetch: async (r) => app.request(r), db: () => deps.db });
apiSuite('node', harness);
accountSuite('node', harness);
