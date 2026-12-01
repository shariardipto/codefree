// SPDX-License-Identifier: Apache-2.0
// Account, devices, bootstrap, limits and housekeeping: one suite for workerd (D1) and Node (SQLite).
import { serverSchema as s } from '@codefree/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { runHousekeeping } from '../src/housekeeping.js';
import { type Harness, req, seedSession, seedUser } from './api.suite.js';

const send = (method: string, path: string, token: string, body?: unknown) =>
  req(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
  });

export function accountSuite(runtime: string, h: () => Harness) {
  describe(`account API on ${runtime}`, () => {
    const call = async (method: string, path: string, token: string, body?: unknown) =>
      h().fetch(send(method, path, token, body));

    it('deletes the account only from the web, after the email is typed', async () => {
      const db = h().db();
      await seedUser(db, 'u4', 'del@example.com');
      await seedSession(db, 'u4', 'web', 'tok-web-4');
      await seedSession(db, 'u4', 'cli', 'tok-cli-4');
      expect((await call('DELETE', '/api/v1/me', 'tok-cli-4', { confirm: 'del@example.com' })).status).toBe(
        403,
      );
      expect((await call('DELETE', '/api/v1/me', 'tok-web-4', { confirm: 'nope' })).status).toBe(400);
      expect((await call('DELETE', '/api/v1/me', 'tok-web-4', { confirm: ' DEL@example.com ' })).status).toBe(
        200,
      );
      expect(await db.select().from(s.user).where(eq(s.user.id, 'u4'))).toEqual([]);
      expect(await db.select().from(s.device).where(eq(s.device.userId, 'u4'))).toEqual([]);
      expect((await call('GET', '/api/v1/devices', 'tok-cli-4')).status).toBe(401);
    });

    it('lists, renames and revokes devices with the right permissions', async () => {
      const db = h().db();
      await seedUser(db, 'u5', 'dev@example.com');
      await seedSession(db, 'u5', 'web', 'tok-web-5');
      await seedSession(db, 'u5', 'cli', 'tok-cli-5');
      const list = await call('GET', '/api/v1/devices', 'tok-cli-5');
      expect(list.status).toBe(200);
      const { devices } = (await list.json()) as { devices: Array<{ kind: string; current: boolean }> };
      expect(devices.map((d) => `${d.kind}:${d.current}`).sort()).toEqual(['cli:true', 'web:false']);
      // A CLI may rename itself, not other devices, and may not revoke anything.
      expect(
        (await call('PATCH', '/api/v1/devices/device-tok-cli-5', 'tok-cli-5', { name: 'laptop' })).status,
      ).toBe(200);
      expect(
        (await call('PATCH', '/api/v1/devices/device-tok-web-5', 'tok-cli-5', { name: 'x' })).status,
      ).toBe(403);
      expect((await call('DELETE', '/api/v1/devices/device-tok-cli-5', 'tok-cli-5')).status).toBe(403);
      expect((await call('DELETE', '/api/v1/devices/no-such-device', 'tok-web-5')).status).toBe(404);
      expect((await call('DELETE', '/api/v1/devices/device-tok-cli-5', 'tok-web-5')).status).toBe(200);
      expect((await call('GET', '/api/v1/devices', 'tok-cli-5')).status).toBe(401);
      const actions = (await db.select().from(s.auditLog).where(eq(s.auditLog.userId, 'u5'))).map(
        (a) => a.action,
      );
      expect(actions.sort()).toEqual(['device.rename', 'device.revoke']);
    });

    it('starts an app with one call: the account, this device and the devices added lately', async () => {
      const db = h().db();
      await seedUser(db, 'u7', 'boot@example.com');
      await seedSession(db, 'u7', 'web', 'tok-web-7');
      await seedSession(db, 'u7', 'cli', 'tok-cli-7');
      const boot = await call('GET', '/api/v1/bootstrap', 'tok-cli-7');
      expect(boot.status).toBe(200);
      // biome-ignore lint/suspicious/noExplicitAny: checking a JSON response.
      const body = (await boot.json()) as Record<string, any>;
      expect(Object.keys(body).sort()).toEqual(['account', 'device', 'devices']);
      expect(body.account).toEqual({ id: 'u7', email: 'boot@example.com', name: 'Ada', image: null });
      expect(body.device).toMatchObject({ id: 'device-tok-cli-7', kind: 'cli', current: true });
      expect(body.devices.count).toBe(2);
      expect(body.devices.recent.map((d: { kind: string }) => d.kind)).toEqual(['web']);
    });

    it('limits pulls per user per minute, with Retry-After', async () => {
      const db = h().db();
      await seedUser(db, 'u8', 'busy@example.com');
      await seedSession(db, 'u8', 'cli', 'tok-cli-8');
      let limited: Response | undefined;
      // 45 tries: even if a minute boundary passes mid-loop, one window must overflow.
      for (let i = 0; i < 45 && !limited; i++) {
        const res = await call('GET', '/api/v1/bootstrap', 'tok-cli-8');
        if (res.status === 429) limited = res;
        else expect(res.status).toBe(200);
      }
      expect(limited?.headers.get('retry-after')).toMatch(/^\d+$/);
      expect(await limited?.json()).toMatchObject({
        error: { code: 'rate_limited', retry_after: expect.any(Number) },
      });
    });

    it('housekeeping purges what has expired', async () => {
      const db = h().db();
      const now = Date.parse('2026-12-31T03:17:00Z');
      const day = 86_400_000;
      await seedUser(db, 'u9', 'old@example.com');
      await db.insert(s.auditLog).values([
        { id: 'old', userId: 'u9', action: 'device.revoke', createdAt: now - 100 * day },
        { id: 'new', userId: 'u9', action: 'device.revoke', createdAt: now - day },
      ]);
      await db.insert(s.connectCode).values([
        { codeHash: 'expired', userId: 'u9', challenge: 'c', state: 's', expiresAt: now - 3 * day },
        { codeHash: 'live', userId: 'u9', challenge: 'c', state: 's', expiresAt: now + 60_000 },
      ]);
      await db.insert(s.session).values({
        id: 'gone',
        userId: 'u9',
        token: 'expired-token',
        expiresAt: new Date(now - 1000),
        createdAt: new Date(now - day),
        updatedAt: new Date(now - day),
      });
      await runHousekeeping(db, now);
      expect(
        (await db.select().from(s.auditLog).where(eq(s.auditLog.userId, 'u9'))).map((a) => a.id),
      ).toEqual(['new']);
      expect(
        (await db.select().from(s.connectCode).where(eq(s.connectCode.userId, 'u9'))).map((c) => c.codeHash),
      ).toEqual(['live']);
      expect(await db.select().from(s.session).where(eq(s.session.userId, 'u9'))).toEqual([]);
    });
  });
}
