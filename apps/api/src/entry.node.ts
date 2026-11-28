// SPDX-License-Identifier: Apache-2.0
// Node entry for Docker self-hosting (doc/09-hosting.md, self-host). Configure with environment variables.
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from './app.js';
import { createNodeDeps } from './node.js';

const env = process.env;
const required = (name: string): string => {
  const v = env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
};
const oauth = (id?: string, secret?: string) =>
  id && secret ? { clientId: id, clientSecret: secret } : undefined;

const deps = createNodeDeps({
  dbPath: env.CODEFREE_DB ?? '/data/codefree.db',
  migrationsDir: env.CODEFREE_MIGRATIONS,
  secret: required('BETTER_AUTH_SECRET'),
  baseURL: required('BETTER_AUTH_URL'),
  google: oauth(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
  github: oauth(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
});

const app = createApp(() => deps);
// The web app's static files, served from the same origin as the API (doc/09-hosting.md, self-host).
const webDir = env.CODEFREE_WEB_DIR;
if (webDir) {
  app.use('*', serveStatic({ root: webDir }));
  app.get('*', serveStatic({ root: webDir, path: 'index.html' }));
}
const port = Number(env.PORT ?? 8787);
serve({ fetch: app.fetch, port });
console.log(`codefree api listening on :${port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    deps.close();
    process.exit(0);
  });
}
