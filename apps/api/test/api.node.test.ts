// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createNodeDeps } from '../src/node.js';
import { accountSuite } from './account.suite.js';
import { apiSuite, type Harness, ORIGIN, req, seedSession, seedUser } from './api.suite.js';
import { settingsSuite } from './settings.suite.js';
import { usageSuite } from './usage.suite.js';

let deps: ReturnType<typeof createNodeDeps>;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  deps = createNodeDeps({
    dbPath: ':memory:',
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: ORIGIN,
    google: { clientId: 'test-google-id', clientSecret: 'test-google-secret' },
    github: { clientId: 'test-github-id', clientSecret: 'test-github-secret' },
    keyEncryptionKey: 'k1:Ae6s1Q0V9mHq3xT2bY7cW4nR8pK5jL0dF1gS6hU2vZw',
  });
  app = createApp(() => deps);
});
afterEach(() => deps.close());

const harness = (): Harness => ({ fetch: async (r) => app.request(r), db: () => deps.db });
apiSuite('node', harness);
accountSuite('node', harness);
settingsSuite('node', harness);
usageSuite('node', harness);

describe('a server without KEY_ENCRYPTION_KEY', () => {
  it('still serves settings, and says it can’t store keys yet', async () => {
    const bare = createNodeDeps({
      dbPath: ':memory:',
      secret: 'test-secret-0123456789-0123456789-0123456789',
      baseURL: ORIGIN,
    });
    const bareApp = createApp(() => bare);
    try {
      await seedUser(bare.db, 'n1', 'nokey@example.com');
      await seedSession(bare.db, 'n1', 'cli', 'tok-n1');
      const auth = { authorization: 'Bearer tok-n1' };
      expect((await bareApp.request(req('/api/v1/settings?keys=1', { headers: auth }))).status).toBe(200);
      const refused = await bareApp.request(
        req('/api/v1/keys/c-groq', {
          method: 'PUT',
          body: JSON.stringify({ key: 'gsk_x' }),
          headers: { ...auth, 'content-type': 'application/json' },
        }),
      );
      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({ error: { code: 'unavailable' } });
    } finally {
      bare.close();
    }
  });
});
