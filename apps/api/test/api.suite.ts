// SPDX-License-Identifier: Apache-2.0
// Gate A check 4: ONE API suite, run against workerd (D1) and Node (better-sqlite3). Same expectations.
import { type ServerDb, serverSchema as s } from '@codefree/db';
import { describe, expect, it } from 'vitest';

export const ORIGIN = 'http://localhost';

export interface Harness {
  fetch(request: Request): Promise<Response>;
  db(): ServerDb;
}

export const req = (path: string, init: RequestInit = {}) =>
  new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: { origin: ORIGIN, ...(init.headers as Record<string, string>) },
  });
export const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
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

    it('serves /me to a web session, with linked providers, and refuses other devices', async () => {
      const db = h().db();
      await seedUser(db, 'u1', 'ada@example.com');
      await db.insert(s.account).values({
        id: 'a1',
        userId: 'u1',
        accountId: 'gh-1',
        providerId: 'github',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await seedSession(db, 'u1', 'web', 'tok-web-1');
      await seedSession(db, 'u1', 'cli', 'tok-cli-1');
      const res = await h().fetch(req('/api/v1/me', { headers: { authorization: 'Bearer tok-web-1' } }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        user: { id: 'u1', email: 'ada@example.com', name: 'Ada', image: null },
        providers: ['github'],
        quota: {
          items: { used: 0, limit: 300 },
          bytes: { used: 0, limit: 262_144 },
          devices: { used: 2, limit: 10 },
        },
      });
      const cli = await h().fetch(req('/api/v1/me', { headers: { authorization: 'Bearer tok-cli-1' } }));
      expect(cli.status).toBe(403);
      const nobody = await h().fetch(
        req('/api/v1/me', { headers: { authorization: 'Bearer not-a-session' } }),
      );
      expect(nobody.status).toBe(401);
    });

    it('exposes only the auth routes Codefree uses, and keeps web-only ones for web sessions', async () => {
      const db = h().db();
      await seedUser(db, 'u2', 'bo@example.com');
      await seedSession(db, 'u2', 'cli', 'tok-cli-2');
      for (const path of ['/api/auth/sign-up/email', '/api/auth/revoke-sessions', '/api/auth/delete-user']) {
        const res = await h().fetch(post(path, {}, { authorization: 'Bearer tok-cli-2' }));
        expect(res.status, path).toBe(404);
      }
      const approveAsCli = await h().fetch(
        post('/api/auth/device/approve', { userCode: 'ABCD-EFGH' }, { authorization: 'Bearer tok-cli-2' }),
      );
      expect(approveAsCli.status).toBe(403);
      const approveAnonymous = await h().fetch(post('/api/auth/device/approve', { userCode: 'ABCD-EFGH' }));
      expect(approveAnonymous.status).toBe(401);
    });

    it('connects an IDE: the web session gets a code, the editor exchanges it once', async () => {
      const db = h().db();
      await seedUser(db, 'u3', 'cy@example.com');
      await seedSession(db, 'u3', 'web', 'tok-web-3');
      await seedSession(db, 'u3', 'cli', 'tok-cli-3');
      const verifier = 'a-long-enough-pkce-verifier-0123456789-abcdefghij';
      const digest = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
      );
      const challenge = btoa(String.fromCharCode(...digest))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      const state = 'ide-state-0123456789abcdef';

      const asCli = await h().fetch(
        post('/api/v1/connect/start', { state, challenge }, { authorization: 'Bearer tok-cli-3' }),
      );
      expect(asCli.status).toBe(403);
      const bad = await h().fetch(
        post('/api/v1/connect/start', { state }, { authorization: 'Bearer tok-web-3' }),
      );
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({
        error: { code: 'invalid_request', message: expect.stringContaining('challenge') },
      });

      const start = await h().fetch(
        post('/api/v1/connect/start', { state, challenge }, { authorization: 'Bearer tok-web-3' }),
      );
      expect(start.status).toBe(200);
      const { code } = (await start.json()) as { code: string };
      const exchange = () =>
        h().fetch(
          post(
            '/api/v1/connect/exchange',
            { code, state, verifier },
            { 'user-agent': 'codefree-vscode/0.1.0 (win32; x64)' },
          ),
        );
      const first = await exchange();
      expect(first.status).toBe(200);
      const { token, device_id } = (await first.json()) as { token: string; device_id: string };
      expect(device_id).toBeTruthy();
      const me = await h().fetch(req('/api/v1/me', { headers: { authorization: `Bearer ${token}` } }));
      expect(me.status).toBe(403); // an editor session can sync, not manage the account
      expect((await exchange()).status).toBe(401);
    });
  });
}

export async function seedUser(db: ServerDb, id: string, email: string) {
  const now = new Date();
  await db
    .insert(s.user)
    .values({ id, name: 'Ada', email, emailVerified: true, createdAt: now, updatedAt: now });
}

/** A session plus its device row, as sign-in would create them. */
export async function seedSession(db: ServerDb, userId: string, kind: 'web' | 'cli', token: string) {
  const now = Date.now();
  await db.insert(s.session).values({
    id: `session-${token}`,
    userId,
    token,
    expiresAt: new Date(now + 86_400_000),
    createdAt: new Date(now),
    updatedAt: new Date(now),
  });
  await db.insert(s.device).values({
    id: `device-${token}`,
    userId,
    sessionId: `session-${token}`,
    kind,
    name: kind,
    createdAt: now,
    lastSeenAt: now,
  });
}
