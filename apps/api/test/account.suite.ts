// SPDX-License-Identifier: Apache-2.0
// Account, devices, vault, bootstrap, limits and housekeeping: one suite for workerd (D1) and Node (SQLite).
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

const itemId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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

    it('keeps the vault safe: create once, rewrap at the version read, rotate only from the web', async () => {
      const db = h().db();
      await seedUser(db, 'u6', 'vault@example.com');
      await seedSession(db, 'u6', 'web', 'tok-web-6');
      await seedSession(db, 'u6', 'cli', 'tok-cli-6');
      const kdf = { alg: 'argon2id', m: 65_536, t: 3, p: 1, salt: 'c2FsdHNhbHRzYWx0c2FsdA' };
      const wrap = `AQ${'x'.repeat(80)}`;
      const vault = (v: number, prev: number | null, extra: object = {}) => ({
        key_version: v,
        previous_key_version: prev,
        kdf,
        wrap_passphrase: wrap,
        wrap_recovery: wrap,
        ...extra,
      });
      const put = (token: string, body: object) => call('PUT', '/api/v1/vault', token, body);

      expect((await call('GET', '/api/v1/vault', 'tok-cli-6')).status).toBe(404);
      expect((await put('tok-cli-6', vault(1, null, { kdf: { ...kdf, m: 1024 } }))).status).toBe(400);
      expect((await put('tok-cli-6', vault(1, null))).status).toBe(200);
      const again = await put('tok-web-6', vault(1, null));
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ error: { code: 'stale_vault' } });
      expect((await put('tok-cli-6', vault(1, 1, { wrap_passphrase: `AQ${'y'.repeat(80)}` }))).status).toBe(
        200,
      );
      expect((await put('tok-cli-6', vault(2, 1))).status).toBe(403);
      expect((await put('tok-web-6', vault(3, 1))).status).toBe(400);
      expect((await put('tok-web-6', vault(2, 1))).status).toBe(200);
      expect((await put('tok-web-6', vault(2, 1))).status).toBe(409); // another device already rotated
      const got = (await (await call('GET', '/api/v1/vault', 'tok-cli-6')).json()) as Record<string, unknown>;
      expect(got).toMatchObject({ key_version: 2, kdf, wrap_passphrase: wrap, wrap_recovery: wrap });
      const actions = (await db.select().from(s.auditLog).where(eq(s.auditLog.userId, 'u6'))).map(
        (a) => a.action,
      );
      expect(actions.sort()).toEqual(['vault.create', 'vault.rewrap', 'vault.rotate']);
    });

    it('bootstraps with the account, vault, devices and changes; a vault reset sends every device back to 0', async () => {
      const db = h().db();
      await seedUser(db, 'u7', 'boot@example.com');
      await seedSession(db, 'u7', 'web', 'tok-web-7');
      await seedSession(db, 'u7', 'cli', 'tok-cli-7');
      for (const n of [1, 2, 3]) {
        await db.insert(s.syncItem).values({
          userId: 'u7',
          itemId: itemId(n),
          rev: n,
          updatedAt: 1000 + n,
          size: 3,
          ciphertext: new Uint8Array([1, 2, n]),
          deviceId: 'device-tok-cli-7',
        });
      }
      await db.insert(s.syncCounter).values({ userId: 'u7', rev: 3, items: 3, bytes: 9 });
      const boot = await call('GET', '/api/v1/bootstrap?since=1', 'tok-cli-7');
      expect(boot.status).toBe(200);
      // biome-ignore lint/suspicious/noExplicitAny: checking a JSON response.
      const body = (await boot.json()) as Record<string, any>;
      expect(body.account).toEqual({ id: 'u7', email: 'boot@example.com', name: 'Ada', image: null });
      expect(body.device).toMatchObject({ id: 'device-tok-cli-7', kind: 'cli', current: true });
      expect(body.vault).toBeNull();
      expect(body.devices.count).toBe(2);
      expect(body.devices.recent.map((d: { kind: string }) => d.kind)).toEqual(['web']);
      expect(body.changes).toEqual({
        rev: 3,
        more: false,
        reset: false,
        items: [2, 3].map((n) => ({
          item_id: itemId(n),
          rev: n,
          updated_at: 1000 + n,
          deleted: false,
          ciphertext: n === 2 ? 'AQIC' : 'AQID',
          device_id: 'device-tok-cli-7',
        })),
      });
      expect((await call('GET', '/api/v1/bootstrap?since=-1', 'tok-cli-7')).status).toBe(400);

      expect(
        (await call('POST', '/api/v1/vault/reset', 'tok-cli-7', { confirm: 'boot@example.com' })).status,
      ).toBe(403);
      const reset = await call('POST', '/api/v1/vault/reset', 'tok-web-7', { confirm: 'boot@example.com' });
      expect(await reset.json()).toEqual({ reset: true, rev: 4 });
      const stale = (await (await call('GET', '/api/v1/bootstrap?since=3', 'tok-cli-7')).json()) as {
        changes: unknown;
      };
      expect(stale.changes).toEqual({ rev: 4, items: [], more: false, reset: true });
      const fresh = (await (await call('GET', '/api/v1/bootstrap?since=0', 'tok-cli-7')).json()) as {
        changes: unknown;
      };
      expect(fresh.changes).toEqual({ rev: 4, items: [], more: false, reset: false });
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

    it('pushes and pulls encrypted items over HTTP, with validation and stale answers', async () => {
      const db = h().db();
      await seedUser(db, 'u10', 'sync@example.com');
      await seedSession(db, 'u10', 'cli', 'tok-cli-10');
      await seedSession(db, 'u10', 'web', 'tok-web-10');
      const item = (n: number, updated_at: number, ciphertext: string | null = 'AQID') => ({
        item_id: itemId(100 + n),
        updated_at,
        deleted: ciphertext === null,
        ciphertext,
      });
      const push = (token: string, items: unknown[]) => call('POST', '/api/v1/sync/push', token, { items });

      const first = await push('tok-cli-10', [item(1, 10), item(2, 10)]);
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({
        rev: 2,
        results: [
          { status: 'ok', rev: 1 },
          { status: 'ok', rev: 2 },
        ],
      });
      const stale = await push('tok-web-10', [item(1, 5, 'BAUG')]);
      expect(await stale.json()).toMatchObject({
        results: [{ status: 'stale', current: { updated_at: 10, ciphertext: 'AQID' } }],
      });

      const pulled = await call('GET', '/api/v1/sync/pull?since=1&limit=10', 'tok-web-10');
      expect(await pulled.json()).toMatchObject({
        rev: 2,
        more: false,
        reset: false,
        items: [{ rev: 2, device_id: 'device-tok-cli-10' }],
      });

      const badDelete = await push('tok-cli-10', [{ ...item(3, 10), deleted: true }]);
      expect(badDelete.status).toBe(400);
      expect(await badDelete.json()).toMatchObject({
        error: { message: expect.stringContaining('ciphertext') },
      });
      expect(
        (
          await push(
            'tok-cli-10',
            Array.from({ length: 51 }, (_, n) => item(10 + n, 1)),
          )
        ).status,
      ).toBe(400);
      expect((await push('tok-cli-10', [item(4, 1), item(4, 2)])).status).toBe(400);
      expect((await call('GET', '/api/v1/sync/pull?limit=500', 'tok-cli-10')).status).toBe(400);
    });

    it('housekeeping purges what has expired and records the tombstone purge point', async () => {
      const db = h().db();
      const now = Date.parse('2026-12-31T03:17:00Z');
      const day = 86_400_000;
      await seedUser(db, 'u9', 'old@example.com');
      await db.insert(s.syncCounter).values({ userId: 'u9', rev: 3, items: 1, bytes: 1 });
      const item = (n: number, deleted: boolean, updatedAt: number) => ({
        userId: 'u9',
        itemId: itemId(90 + n),
        rev: n,
        updatedAt,
        deleted,
        size: 0,
        deviceId: 'd',
      });
      await db
        .insert(s.syncItem)
        .values([item(1, true, now - 40 * day), item(2, true, now - day), item(3, false, now - 40 * day)]);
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
        (await db.select().from(s.syncItem).where(eq(s.syncItem.userId, 'u9'))).map((i) => i.rev).sort(),
      ).toEqual([2, 3]);
      expect(
        (await db.select().from(s.syncCounter).where(eq(s.syncCounter.userId, 'u9')))[0]?.purgedRev,
      ).toBe(1);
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
