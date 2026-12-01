// SPDX-License-Identifier: Apache-2.0
// The account and its devices (doc/08-data-api.md, hosted API; doc/05-accounts-sync.md, quotas).
import { activeDeviceCount, type DeviceRow, listDevices, renameDevice, revokeDevice } from '@codefree/auth';
import { serverSchema as s } from '@codefree/db';
import { CodefreeError, DEFAULT_QUOTAS } from '@codefree/shared';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { type AppEnv, auditQuery, jsonBody, limitPulls, nowOf, requireCaller } from '../http.js';

/** Typed confirmation for destructive actions: the account's email address. */
export const Confirm = z.object({ confirm: z.string().max(320) });

export const sameEmail = (typed: string, email: string): boolean =>
  typed.trim().toLowerCase() === email.trim().toLowerCase();

/** Devices this new count as "new" for the other devices' banner (doc/05, new-device notice). */
export const NEW_DEVICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function deviceView(device: DeviceRow, currentId: string | undefined) {
  return {
    id: device.id,
    kind: device.kind,
    name: device.name,
    platform: device.platform,
    created_at: device.createdAt,
    last_seen_at: device.lastSeenAt,
    current: device.id === currentId,
  };
}

export function accountRoutes(app: Hono<AppEnv>): void {
  // One call at app start: the account, this device, and the devices added lately (doc/05, new-device notice).
  app.get('/api/v1/bootstrap', async (c) => {
    const caller = await requireCaller(c, 'sync');
    const userId = caller.user.id;
    await limitPulls(c, userId);
    const now = nowOf(c);
    const devices = await listDevices(c.var.deps.db, userId);
    const currentId = caller.device?.id;
    return c.json({
      account: { id: userId, email: caller.user.email, name: caller.user.name, image: caller.user.image },
      device: caller.device ? deviceView(caller.device, currentId) : null,
      devices: {
        count: devices.length,
        recent: devices
          .filter((d) => d.id !== currentId && d.createdAt > now - NEW_DEVICE_WINDOW_MS)
          .map((d) => deviceView(d, currentId)),
      },
    });
  });

  app.get('/api/v1/me', async (c) => {
    const { user } = await requireCaller(c, 'account:read');
    const { db } = c.var.deps;
    const accounts = await db
      .select({ providerId: s.account.providerId })
      .from(s.account)
      .where(eq(s.account.userId, user.id));
    return c.json({
      user: { id: user.id, email: user.email, name: user.name, image: user.image },
      providers: [...new Set(accounts.map((a: { providerId: string }) => a.providerId))].sort(),
      quota: {
        devices: { used: await activeDeviceCount(db, user.id), limit: DEFAULT_QUOTAS.devicesPerUser },
      },
    });
  });

  // Deletes every row for the user (foreign keys cascade). Devices keep their local copies (doc/05).
  app.delete('/api/v1/me', async (c) => {
    const { user } = await requireCaller(c, 'account:delete');
    const { confirm } = await jsonBody(c, Confirm);
    if (!sameEmail(confirm, user.email)) {
      throw new CodefreeError('invalid_request', 'confirm: type the account email to delete the account.');
    }
    await c.var.deps.db.delete(s.user).where(eq(s.user.id, user.id));
    return c.json({ deleted: true });
  });

  app.get('/api/v1/devices', async (c) => {
    const caller = await requireCaller(c, 'devices:read');
    const devices = await listDevices(c.var.deps.db, caller.user.id);
    return c.json({ devices: devices.map((d) => deviceView(d, caller.device?.id)) });
  });

  // Web sessions rename any device; other devices may rename only themselves.
  app.patch('/api/v1/devices/:id', async (c) => {
    const caller = await requireCaller(c, 'devices:read');
    const id = c.req.param('id');
    if (!caller.permissions.has('devices:manage') && id !== caller.device?.id) {
      throw new CodefreeError('forbidden', 'Only a web session can rename other devices.');
    }
    const { name } = await jsonBody(c, z.object({ name: z.string().min(1).max(256) }));
    const { db } = c.var.deps;
    if (!(await renameDevice(db, caller.user.id, id, name)))
      throw new CodefreeError('not_found', 'No such device.');
    await auditQuery(db, { userId: caller.user.id, action: 'device.rename', deviceId: id, now: nowOf(c) });
    return c.json({ renamed: true });
  });

  app.delete('/api/v1/devices/:id', async (c) => {
    const caller = await requireCaller(c, 'devices:manage');
    const id = c.req.param('id');
    const { db } = c.var.deps;
    const now = nowOf(c);
    if (!(await revokeDevice(db, caller.user.id, id, now)))
      throw new CodefreeError('not_found', 'No such device.');
    await auditQuery(db, { userId: caller.user.id, action: 'device.revoke', deviceId: id, now });
    return c.json({ revoked: true });
  });
}
