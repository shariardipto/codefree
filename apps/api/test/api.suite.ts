// SPDX-License-Identifier: Apache-2.0
// Gate A check 4: ONE API suite, run against workerd (D1) and Node (better-sqlite3). Same expectations.
import { type ServerDb, serverSchema as s } from '@codefree/db';
import { describe, expect, it } from 'vitest';

export const ORIGIN = 'http://localhost';

export interface Harness {
  fetch(request: Request): Promise<Response>;
  db(): ServerDb;
}

const req = (path: string, init: RequestInit = {}) =>
  new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: { origin: ORIGIN, ...(init.headers as Record<string, string>) },
  });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  req(path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...headers },
  });

export function apiSuite(runtime: string, h: () => Harness) {
  describe(`API on ${runtime}`, () => {
    it('health answers without touching the database', async () => {
      const res = await h().fetch(req('/api/v1/health'));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'ok' });
    });

    it('unknown routes use the error format', async () => {
      const res = await h().fetch(req('/api/v1/nope'));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } });
    });

    it('rejects /me without a session', async () => {
      const res = await h().fetch(req('/api/v1/me'));
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } });
    });

    it('starts GitHub and Google sign-in with the configured apps', async () => {
      for (const [provider, host] of [
        ['github', 'https://github.com/login/oauth/authorize'],
        ['google', 'https://accounts.google.com/'],
      ] as const) {
        const res = await h().fetch(post('/api/auth/sign-in/social', { provider, callbackURL: '/' }));
        expect(res.status, provider).toBe(200);
        const { url } = (await res.json()) as { url: string };
        expect(url.startsWith(host), url).toBe(true);
        expect(new URL(url).searchParams.get('client_id')).toBe(`test-${provider}-id`);
      }
    });

    it('runs the RFC 8628 device grant for the CLI (Q3)', async () => {
      const code = await h().fetch(post('/api/auth/device/code', { client_id: 'codefree-cli' }));
      expect(code.status).toBe(200);
      const body = (await code.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ interval: 5, expires_in: 1800 });
      expect(typeof body.device_code).toBe('string');
      expect(typeof body.user_code).toBe('string');

      const token = await h().fetch(
        post('/api/auth/device/token', {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: body.device_code,
          client_id: 'codefree-cli',
        }),
      );
      expect(token.status).toBe(400);
      expect(await token.json()).toMatchObject({ error: 'authorization_pending' });

      const unknownClient = await h().fetch(post('/api/auth/device/code', { client_id: 'someone-else' }));
      expect(unknownClient.status).toBe(400);
    });

    it('serves /me for a bearer device session, with linked providers', async () => {
      const db = h().db();
      const now = new Date();
      await db.insert(s.user).values({
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(s.account).values({
        id: 'a1',
        userId: 'u1',
        accountId: 'gh-1',
        providerId: 'github',
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(s.session).values({
        id: 's1',
        userId: 'u1',
        token: 'tok-device-1',
        expiresAt: new Date(now.getTime() + 86_400_000),
        createdAt: now,
        updatedAt: now,
      });
      const res = await h().fetch(req('/api/v1/me', { headers: { authorization: 'Bearer tok-device-1' } }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        user: { id: 'u1', email: 'ada@example.com', name: 'Ada', image: null },
        providers: ['github'],
      });

      const expired = await h().fetch(
        req('/api/v1/me', { headers: { authorization: 'Bearer not-a-session' } }),
      );
      expect(expired.status).toBe(401);
    });
  });
}
