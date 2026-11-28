// SPDX-License-Identifier: Apache-2.0
// The control-plane Hono app, shared by the Worker and Node entries (doc/02-architecture.md, portability).
import {
  type Auth,
  authenticate,
  authRouteRule,
  type Caller,
  DEVICE_NAME_HEADER,
  exchangeConnect,
  LAST_SEEN_INTERVAL_MS,
  type Permission,
  startConnect,
  touchDevice,
} from '@codefree/auth';
import { type ServerDb, serverSchema } from '@codefree/db';
import type { LiveHub } from '@codefree/platform';
import { CodefreeError, toErrorBody } from '@codefree/shared';
import { eq } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

export interface AppDeps {
  auth: Auth;
  db: ServerDb;
  /** Live "something changed" channel; the Node hub lands in P1-04. */
  liveHub?: LiveHub | undefined;
  now?: () => number;
}

type AppEnv = { Bindings: object; Variables: { deps: AppDeps } };

const nowOf = (c: Context<AppEnv>) => (c.var.deps.now ?? Date.now)();

/** The signed-in caller, holding `permission` if one is given. Records device activity at most hourly. */
async function requireCaller(c: Context<AppEnv>, permission?: Permission): Promise<Caller> {
  const { auth, db } = c.var.deps;
  const caller = await authenticate(auth, db, c.req.raw.headers);
  if (!caller) throw new CodefreeError('unauthorized', 'Sign in first.');
  if (caller.user.blocked) throw new CodefreeError('forbidden', 'This account is blocked.');
  if (permission && !caller.permissions.has(permission)) {
    throw new CodefreeError('forbidden', 'Only a web session can do this. Use the Codefree web app.');
  }
  const now = nowOf(c);
  if (caller.device && caller.device.lastSeenAt < now - LAST_SEEN_INTERVAL_MS) {
    await touchDevice(db, caller.device.id, now);
  }
  return caller;
}

/** Parses a JSON body; a failure names the field (doc/08, errors). */
async function jsonBody<T extends z.ZodType>(c: Context<AppEnv>, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new CodefreeError('invalid_request', 'The body must be JSON.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join('.') || 'body';
    throw new CodefreeError('invalid_request', `${field}: ${issue?.message ?? 'invalid'}`);
  }
  return parsed.data;
}

const ConnectStart = z.object({ state: z.string().max(256), challenge: z.string().max(256) });
const ConnectExchange = z.object({
  code: z.string().max(64),
  state: z.string().max(256),
  verifier: z.string().max(256),
  name: z.string().max(256).optional(),
});

/** `resolve` builds (or returns cached) dependencies for the runtime's bindings. */
export function createApp(resolve: (bindings: object) => AppDeps) {
  const app = new Hono<AppEnv>();

  // Liveness: touches no database and builds no dependencies (doc/08, health).
  app.get('/api/v1/health', (c) => c.json({ status: 'ok' }));

  app.use('/api/*', async (c, next) => {
    c.set('deps', resolve(c.env));
    await next();
  });

  // Better Auth, behind Codefree's route rules: unlisted routes don't exist, and web-only ones need a web session.
  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    const path = new URL(c.req.url).pathname.slice('/api/auth'.length);
    const rule = authRouteRule(c.req.method, path);
    if (!rule) throw new CodefreeError('not_found', 'Not found');
    if (rule !== 'public') await requireCaller(c, rule === 'session' ? undefined : rule);
    return c.var.deps.auth.handler(c.req.raw);
  });

  app.get('/api/v1/me', async (c) => {
    const { user } = await requireCaller(c, 'account:read');
    const accounts = await c.var.deps.db
      .select({ providerId: serverSchema.account.providerId })
      .from(serverSchema.account)
      .where(eq(serverSchema.account.userId, user.id));
    return c.json({
      user: { id: user.id, email: user.email, name: user.name, image: user.image },
      providers: [...new Set(accounts.map((a: { providerId: string }) => a.providerId))].sort(),
    });
  });

  // IDE connect (doc/05, device sessions): the web app asks for a code, the editor exchanges it.
  app.post('/api/v1/connect/start', async (c) => {
    const caller = await requireCaller(c, 'devices:manage');
    const body = await jsonBody(c, ConnectStart);
    const { code, expiresAt } = await startConnect(c.var.deps.db, {
      userId: caller.user.id,
      ...body,
      now: nowOf(c),
    });
    return c.json({ code, expires_at: expiresAt });
  });

  app.post('/api/v1/connect/exchange', async (c) => {
    const body = await jsonBody(c, ConnectExchange);
    const session = await exchangeConnect(c.var.deps.db, c.var.deps.auth, {
      code: body.code,
      state: body.state,
      verifier: body.verifier,
      now: nowOf(c),
      userAgent: c.req.header('user-agent') ?? null,
      name: body.name ?? c.req.header(DEVICE_NAME_HEADER) ?? null,
    });
    return c.json({ token: session.token, device_id: session.deviceId, expires_at: session.expiresAt });
  });

  app.get('/api/v1/sync/live', async (c) => {
    const caller = await requireCaller(c, 'sync');
    const hub = c.var.deps.liveHub;
    if (!hub) throw new CodefreeError('internal', 'Live sync is not available on this server yet.');
    return hub.accept(c.req.raw, caller.user.id, caller.device?.id ?? caller.session.id);
  });

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found' } }, 404));

  app.onError((err, c) => {
    const { status, body } = toErrorBody(err);
    return c.json(body, status as ContentfulStatusCode);
  });

  return app;
}
