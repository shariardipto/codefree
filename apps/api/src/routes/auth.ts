// SPDX-License-Identifier: Apache-2.0
// Better Auth behind Codefree's route rules, and IDE connect (doc/05-accounts-sync.md; doc/08-data-api.md).
import { authRouteRule, DEVICE_NAME_HEADER, exchangeConnect, startConnect } from '@codefree/auth';
import { CodefreeError } from '@codefree/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
import { type AppEnv, jsonBody, nowOf, requireCaller } from '../http.js';

const ConnectStart = z.object({ state: z.string().max(256), challenge: z.string().max(256) });
const ConnectExchange = z.object({
  code: z.string().max(64),
  state: z.string().max(256),
  verifier: z.string().max(256),
  name: z.string().max(256).optional(),
});

export function authRoutes(app: Hono<AppEnv>): void {
  // Unlisted Better Auth routes don't exist; web-only ones need a web session.
  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    const path = new URL(c.req.url).pathname.slice('/api/auth'.length);
    const rule = authRouteRule(c.req.method, path);
    if (!rule) throw new CodefreeError('not_found', 'Not found');
    if (rule !== 'public') await requireCaller(c, rule === 'session' ? undefined : rule);
    return c.var.deps.auth.handler(c.req.raw);
  });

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
}
