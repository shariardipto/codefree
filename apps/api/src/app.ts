// SPDX-License-Identifier: Apache-2.0
// The control-plane Hono app, shared by the Worker and Node entries (doc/02-architecture.md, portability).
import { toErrorBody } from '@codefree/shared';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppDeps, AppEnv } from './http.js';
import { accountRoutes } from './routes/account.js';
import { authRoutes } from './routes/auth.js';
import { settingsRoutes } from './routes/settings.js';
import { syncRoutes } from './routes/sync.js';
import { usageRoutes } from './routes/usage.js';
import { vaultRoutes } from './routes/vault.js';

export type { AppDeps } from './http.js';

/** `resolve` builds (or returns cached) dependencies for the runtime's bindings. */
export function createApp(resolve: (bindings: object) => AppDeps) {
  const app = new Hono<AppEnv>();

  // Liveness: touches no database and builds no dependencies (doc/08, health).
  app.get('/api/v1/health', (c) => c.json({ status: 'ok' }));

  app.use('/api/*', async (c, next) => {
    c.set('deps', resolve(c.env));
    await next();
  });

  authRoutes(app);
  accountRoutes(app);
  vaultRoutes(app);
  syncRoutes(app);
  settingsRoutes(app);
  usageRoutes(app);

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found' } }, 404));

  app.onError((err, c) => {
    const { status, body } = toErrorBody(err);
    if (body.error.retry_after !== undefined) c.header('retry-after', String(body.error.retry_after));
    return c.json(body, status as ContentfulStatusCode);
  });

  return app;
}
