// SPDX-License-Identifier: Apache-2.0
// App start and the sync transport (doc/05-accounts-sync.md, sync): bootstrap, pull, push and the live socket.
import { listDevices } from '@codefree/auth';
import { serverSchema as s } from '@codefree/db';
import { CodefreeError, DEFAULT_QUOTAS, Revision } from '@codefree/shared';
import { PushRequest } from '@codefree/sync';
import { pullChanges, pushItems } from '@codefree/sync/server';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { type AppEnv, jsonBody, limitPulls, nowOf, parsed, requireCaller } from '../http.js';
import { deviceView } from './account.js';

/** Devices this new count as "new" for the other devices' banner (doc/05, new-device notice). */
export const NEW_DEVICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const Since = z.object({ since: z.coerce.number().pipe(Revision).default(0) });
const PullQuery = Since.extend({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(DEFAULT_QUOTAS.maxItemsPerPull)
    .default(DEFAULT_QUOTAS.maxItemsPerPull),
});

export function syncRoutes(app: Hono<AppEnv>): void {
  // One call at app start: the account, vault status, devices and the first page of changes.
  app.get('/api/v1/bootstrap', async (c) => {
    const caller = await requireCaller(c, 'sync');
    const userId = caller.user.id;
    await limitPulls(c, userId);
    const { since } = parsed(Since, c.req.query());
    const { db } = c.var.deps;
    const now = nowOf(c);
    const [vault] = await db
      .select({ keyVersion: s.vaultKey.keyVersion, updatedAt: s.vaultKey.updatedAt })
      .from(s.vaultKey)
      .where(eq(s.vaultKey.userId, userId))
      .limit(1);
    const devices = await listDevices(db, userId);
    const currentId = caller.device?.id;
    return c.json({
      account: { id: userId, email: caller.user.email, name: caller.user.name, image: caller.user.image },
      device: caller.device ? deviceView(caller.device, currentId) : null,
      vault: vault ? { key_version: vault.keyVersion, updated_at: vault.updatedAt } : null,
      devices: {
        count: devices.length,
        recent: devices
          .filter((d) => d.id !== currentId && d.createdAt > now - NEW_DEVICE_WINDOW_MS)
          .map((d) => deviceView(d, currentId)),
      },
      changes: await pullChanges(db, userId, since, DEFAULT_QUOTAS.maxItemsPerPull),
    });
  });

  app.get('/api/v1/sync/pull', async (c) => {
    const caller = await requireCaller(c, 'sync');
    await limitPulls(c, caller.user.id);
    const { since, limit } = parsed(PullQuery, c.req.query());
    return c.json(await pullChanges(c.var.deps.db, caller.user.id, since, limit));
  });

  // Items, counter and quota in one batch; then SyncHub tells the user's other devices (doc/05, live updates).
  app.post('/api/v1/sync/push', async (c) => {
    const caller = await requireCaller(c, 'sync');
    const { items } = await jsonBody(c, PushRequest);
    const deviceId = caller.device?.id ?? caller.session.id;
    const outcome = await pushItems(c.var.deps.db, {
      userId: caller.user.id,
      deviceId,
      items,
      now: nowOf(c),
    });
    if (outcome.changed) await c.var.deps.liveHub?.notify(caller.user.id, outcome.rev, deviceId);
    return c.json({ rev: outcome.rev, results: outcome.results });
  });

  app.get('/api/v1/sync/live', async (c) => {
    const caller = await requireCaller(c, 'sync');
    const hub = c.var.deps.liveHub;
    if (!hub) throw new CodefreeError('internal', 'Live sync is not available on this server yet.');
    return hub.accept(c.req.raw, caller.user.id, caller.device?.id ?? caller.session.id);
  });
}
