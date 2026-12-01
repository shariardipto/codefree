// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry (doc/09-hosting.md). Static assets are served before this runs (run_worker_first: /api/*).
import { createAuth, type OAuthApp, WORKERS_CLIENT_IP_HEADER } from '@codefree/auth';
import type { FreeList } from '@codefree/catalog';
import { parseKeyring } from '@codefree/crypto';
import { serverSchema } from '@codefree/db';
import { MemoryRateLimiter, systemClock } from '@codefree/platform';
import { BindingRateLimiter, type RateLimitBinding } from '@codefree/platform/cloudflare';
import { drizzle } from 'drizzle-orm/d1';
import { type AppDeps, createApp } from './app.js';
import { runHousekeeping } from './housekeeping.js';

export interface WorkerEnv {
  DB: D1Database;
  /** Read and write burst limits (deploy/wrangler.jsonc `ratelimits`). Without it, a per-isolate memory limit. */
  RL_PULL?: RateLimitBinding;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Provider keys' master keys (ADR-041; doc/16-operations, R3a). Without it, keys can't be stored. */
  KEY_ENCRYPTION_KEY?: string;
  /** The static assets (deploy/wrangler.jsonc `assets.binding`): the catalog's free.json among them. */
  ASSETS?: { fetch(input: string): Promise<Response> };
}

const oauth = (id?: string, secret?: string): OAuthApp | undefined =>
  id && secret ? { clientId: id, clientSecret: secret } : undefined;

/** The free list, read from the static assets at most hourly per isolate: parsing it costs CPU (10 ms budget). */
let freeList: { at: number; list: FreeList | null } | undefined;
async function loadFreeList(env: WorkerEnv): Promise<FreeList | null> {
  if (freeList && Date.now() - freeList.at < 3_600_000) return freeList.list;
  let list: FreeList | null = null;
  try {
    const res = await env.ASSETS?.fetch('https://assets.local/catalog/v1/free.json');
    if (res?.ok) list = (await res.json()) as FreeList;
  } catch {
    list = null;
  }
  freeList = { at: Date.now(), list };
  return list;
}

// The env object is stable within an isolate, so build dependencies once per env (saves CPU: 10 ms budget).
const cache = new WeakMap<object, AppDeps>();

function depsFor(env: WorkerEnv): AppDeps {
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
      rateLimiter: env.RL_PULL ? new BindingRateLimiter(env.RL_PULL) : new MemoryRateLimiter(systemClock),
      ...(env.KEY_ENCRYPTION_KEY ? { keyring: parseKeyring(env.KEY_ENCRYPTION_KEY) } : {}),
      freeList: () => loadFreeList(env),
    };
    cache.set(env, deps);
  }
  return deps;
}

const app = createApp((bindings) => depsFor(bindings as WorkerEnv));

// biome-ignore lint/style/noDefaultExport: the Workers runtime requires a default-exported handler.
export default {
  fetch: app.fetch,
  // Daily housekeeping (deploy/wrangler.jsonc `triggers`).
  scheduled: async (_controller, env, ctx) => {
    ctx.waitUntil(runHousekeeping(drizzle(env.DB, { schema: serverSchema }), Date.now()));
  },
} satisfies ExportedHandler<WorkerEnv>;
