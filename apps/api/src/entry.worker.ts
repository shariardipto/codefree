// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry (doc/09-hosting.md). Static assets are served before this runs (run_worker_first: /api/*).

import { createAuth, type OAuthApp, WORKERS_CLIENT_IP_HEADER } from '@codefree/auth';
import { serverSchema } from '@codefree/db';
import { DurableObjectLiveHub, SyncHub } from '@codefree/platform/cloudflare';
import { drizzle } from 'drizzle-orm/d1';
import { type AppDeps, createApp } from './app.js';

export { SyncHub };

export interface WorkerEnv {
  DB: D1Database;
  SYNC_HUB: DurableObjectNamespace<SyncHub>;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

const oauth = (id?: string, secret?: string): OAuthApp | undefined =>
  id && secret ? { clientId: id, clientSecret: secret } : undefined;

// The env object is stable within an isolate, so build dependencies once per env (saves CPU: 10 ms budget).
const cache = new WeakMap<object, AppDeps>();

const app = createApp((bindings) => {
  const env = bindings as WorkerEnv;
  let deps = cache.get(env);
  if (!deps) {
    const db = drizzle(env.DB, { schema: serverSchema });
    deps = {
      db,
      auth: createAuth({
        db,
        secret: env.BETTER_AUTH_SECRET,
        baseURL: env.BETTER_AUTH_URL,
        google: oauth(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
        github: oauth(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
        // Cloudflare sets this itself; clients can't forge it.
        clientIpHeader: WORKERS_CLIENT_IP_HEADER,
      }),
      liveHub: new DurableObjectLiveHub(env.SYNC_HUB),
    };
    cache.set(env, deps);
  }
  return deps;
});

// biome-ignore lint/style/noDefaultExport: the Workers runtime requires a default-exported handler.
export default { fetch: app.fetch } satisfies ExportedHandler<WorkerEnv>;
