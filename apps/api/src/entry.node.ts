// SPDX-License-Identifier: Apache-2.0
// Node entry for Docker self-hosting (doc/09-hosting.md, self-host). Configure with environment variables.
import { clientIpFromProxyHeader, withClientIp } from '@codefree/auth';
import { NodeLiveHub } from '@codefree/platform/node';
import { type Http2Bindings, type HttpBindings, serve } from '@hono/node-server';
import { createApp } from './app.js';
import { runHousekeeping } from './housekeeping.js';
import { createNodeDeps, liveIdentity } from './node.js';
import { mountWeb } from './web.js';

const env = process.env;
const required = (name: string): string => {
  const v = env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
};
const oauth = (id?: string, secret?: string) =>
  id && secret ? { clientId: id, clientSecret: secret } : undefined;

const liveHub = new NodeLiveHub();
const deps = createNodeDeps({
  dbPath: env.CODEFREE_DB ?? '/data/codefree.db',
  migrationsDir: env.CODEFREE_MIGRATIONS,
  secret: required('BETTER_AUTH_SECRET'),
  baseURL: required('BETTER_AUTH_URL'),
  google: oauth(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
  github: oauth(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
  liveHub,
  keyEncryptionKey: env.KEY_ENCRYPTION_KEY,
});

const app = createApp(() => deps);
// The web app's static files, served from the same origin as the API, with its CSP (doc/09-hosting.md, self-host).
const webDir = env.CODEFREE_WEB_DIR;
if (webDir) mountWeb(app, webDir);
const port = Number(env.PORT ?? 8787);
// Behind a reverse proxy, name the header it writes (e.g. x-forwarded-for); otherwise the socket address is used.
const proxyHeader = env.CODEFREE_PROXY_IP_HEADER?.toLowerCase();
const server = serve({
  fetch: (request: Request, bindings: HttpBindings | Http2Bindings) => {
    const ip = proxyHeader
      ? clientIpFromProxyHeader(request.headers.get(proxyHeader), proxyHeader)
      : bindings.incoming.socket.remoteAddress;
    return app.fetch(withClientIp(request, ip), bindings);
  },
  port,
});
// Live sync: WebSocket upgrades go to the in-process hub (doc/05, live updates).
liveHub.attach(server as import('node:http').Server, '/api/v1/sync/live', liveIdentity(deps));
console.log(`codefree api listening on :${port}`);

// Daily housekeeping, the Node counterpart of the Worker's cron trigger.
const DAY_MS = 24 * 60 * 60 * 1000;
const housekeeping = () =>
  runHousekeeping(deps.db, Date.now()).catch((err: unknown) => console.error('housekeeping failed', err));
setTimeout(housekeeping, 60_000).unref();
setInterval(housekeeping, DAY_MS).unref();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    liveHub.close();
    deps.close();
    process.exit(0);
  });
}
