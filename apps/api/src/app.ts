// SPDX-License-Identifier: Apache-2.0
// The control-plane Hono app, shared by the Worker and Node entries (doc/02-architecture.md, portability).
import { type ServerDb, serverSchema } from '@codefree/db';
import type { LiveHub } from '@codefree/platform';
import { CodefreeError, toErrorBody } from '@codefree/shared';
import { eq } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Auth } from './auth.js';

export interface AppDeps {
  auth: Auth;
  db: ServerDb;
  /** Live "something changed" channel; the Node hub lands in P1-04. */
  liveHub?: LiveHub | undefined;
}

type AppEnv = { Bindings: object; Variables: { deps: AppDeps } };

async function requireSession(c: Context<AppEnv>) {
  const session = await c.var.deps.auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) throw new CodefreeError('unauthorized', 'Sign in first.');
  if (session.user.blockedAt) throw new CodefreeError('forbidden', 'This account is blocked.');
  return session;
}

/** `resolve` builds (or returns cached) dependencies for the runtime's bindings. */
export function createApp(resolve: (bindings: object) => AppDeps) {
  const app = new Hono<AppEnv>();

  // Liveness: touches no database and builds no dependencies (doc/08, health).
  app.get('/api/v1/health', (c) => c.json({ status: 'ok' }));

  app.use('/api/*', async (c, next) => {
    c.set('deps', resolve(c.env));
    await next();
  });

  app.on(['GET', 'POST'], '/api/auth/*', (c) => c.var.deps.auth.handler(c.req.raw));

  app.get('/api/v1/me', async (c) => {
    const { user } = await requireSession(c);
    const accounts = await c.var.deps.db
      .select({ providerId: serverSchema.account.providerId })
      .from(serverSchema.account)
      .where(eq(serverSchema.account.userId, user.id));
    return c.json({
      user: { id: user.id, email: user.email, name: user.name, image: user.image ?? null },
      providers: [...new Set(accounts.map((a: { providerId: string }) => a.providerId))].sort(),
    });
  });

  app.get('/api/v1/sync/live', async (c) => {
    const { user, session } = await requireSession(c);
    const hub = c.var.deps.liveHub;
    if (!hub) throw new CodefreeError('internal', 'Live sync is not available on this server yet.');
    // P1-04 derives the device from the session's device row; until then the session id stands in.
    const deviceId = c.req.header('x-codefree-device') ?? session.id;
    return hub.accept(c.req.raw, user.id, deviceId);
  });

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found' } }, 404));

  app.onError((err, c) => {
    const { status, body } = toErrorBody(err);
    return c.json(body, status as ContentfulStatusCode);
  });

  return app;
}
