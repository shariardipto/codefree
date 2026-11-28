// SPDX-License-Identifier: Apache-2.0
// The auth database suite: one set of expectations, run on SQLite (node) and on D1 (workerd).
import { type ServerDb, serverSchema as s } from '@codefree/db';
import { CodefreeError } from '@codefree/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Auth,
  activeDeviceCount,
  authenticate,
  CLI_CLIENT_ID,
  createAuth,
  DEVICE_NAME_HEADER,
  exchangeConnect,
  LAST_SEEN_INTERVAL_MS,
  listDevices,
  pkceChallenge,
  renameDevice,
  revokeDevice,
  startConnect,
  touchDevice,
} from '../src/index.js';

const ORIGIN = 'http://localhost';
const T0 = Date.parse('2026-11-29T10:00:00Z');
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const GITHUB_ACCESS_TOKEN = 'gho_plain_access_token_value';

const makeAuth = (db: ServerDb, extra: { maxSignupsPerIpPerDay?: number } = {}) =>
  createAuth({
    db,
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: ORIGIN,
    github: { clientId: 'gh-id', clientSecret: 'gh-secret' },
    google: { clientId: 'g-id', clientSecret: 'g-secret' },
    clientIpHeader: 'x-test-client-ip',
    maxDevices: 10,
    now: () => T0,
    ...extra,
  });

const call = (
  auth: Auth,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        origin: ORIGIN,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
  );

const cookiesFrom = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

/** Runs the real GitHub callback, with GitHub's endpoints stubbed. Returns the callback response. */
async function githubCallback(
  auth: Auth,
  who: { githubId: number; email: string; userAgent?: string; ip?: string },
) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    if (url.href === 'https://github.com/login/oauth/access_token') {
      expect(init?.method ?? (input instanceof Request ? input.method : 'GET')).toBe('POST');
      return json({ access_token: GITHUB_ACCESS_TOKEN, token_type: 'bearer', scope: 'read:user,user:email' });
    }
    if (url.href === 'https://api.github.com/user') {
      return json({
        id: who.githubId,
        login: `user${who.githubId}`,
        name: 'Ada',
        email: null,
        avatar_url: null,
      });
    }
    if (url.href === 'https://api.github.com/user/emails') {
      return json([{ email: who.email, primary: true, verified: true }]);
    }
    return new Response('unexpected request', { status: 599 });
  });
  // Each test user has its own address in the trusted IP header, as real clients do (rate limits are per IP).
  const ip = { 'x-test-client-ip': who.ip ?? `203.0.113.${who.githubId % 250}` };
  const start = await call(auth, '/sign-in/social', {
    body: { provider: 'github', callbackURL: '/' },
    headers: ip,
  });
  expect(start.status).toBe(200);
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state');
  const callback = await call(auth, `/callback/github?code=gh-code&state=${state}`, {
    headers: { ...ip, cookie: cookiesFrom(start), 'user-agent': who.userAgent ?? CHROME_WINDOWS },
  });
  return callback;
}

/** Signs in through the real GitHub callback. Returns the session cookie. */
async function signInWithGitHub(auth: Auth, who: { githubId: number; email: string; userAgent?: string }) {
  const callback = await githubCallback(auth, who);
  expect(callback.status, await callback.clone().text()).toBe(302);
  const cookie = cookiesFrom(callback);
  expect(cookie).toContain('session_token');
  return cookie;
}

/** Runs the CLI device grant, approved by `webCookie`. Returns the token response. */
async function deviceGrant(auth: Auth, webCookie: string, headers: Record<string, string> = {}) {
  const code = (await (await call(auth, '/device/code', { body: { client_id: CLI_CLIENT_ID } })).json()) as {
    device_code: string;
    user_code: string;
  };
  // The approving browser must look the code up first (it shows the user what they are approving).
  const lookup = await call(auth, `/device?user_code=${code.user_code}`, { headers: { cookie: webCookie } });
  expect(lookup.status, await lookup.clone().text()).toBe(200);
  const approve = await call(auth, '/device/approve', {
    body: { userCode: code.user_code },
    headers: { cookie: webCookie },
  });
  expect(approve.status, await approve.clone().text()).toBe(200);
  return call(auth, '/device/token', {
    body: {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: code.device_code,
      client_id: CLI_CLIENT_ID,
    },
    headers,
  });
}

const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });

async function addDevices(db: ServerDb, userId: string, n: number) {
  for (let i = 0; i < n; i++) {
    const sessionId = `extra-session-${userId}-${i}`;
    await db.insert(s.session).values({
      id: sessionId,
      userId,
      token: `extra-token-${userId}-${i}`,
      expiresAt: new Date(T0 + 86_400_000),
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    });
    await db.insert(s.device).values({
      id: `extra-device-${userId}-${i}`,
      userId,
      sessionId,
      kind: 'cli',
      name: `extra ${i}`,
      createdAt: T0,
      lastSeenAt: T0,
    });
  }
}

const verifier = `${'v'.repeat(20)}erifier-0123456789_abcdefghijk~.`;
const STATE = 'editor-state-0123456789';

async function codefreeError(promise: Promise<unknown>): Promise<string> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CodefreeError);
  return (err as CodefreeError).code;
}

export function authSuite(runtime: string, freshDb: () => Promise<ServerDb>) {
  describe(`auth on ${runtime}`, () => {
    afterEach(() => vi.unstubAllGlobals());

    it('GitHub sign-in creates a web device and keeps provider tokens encrypted', async () => {
      const db = await freshDb();
      const auth = makeAuth(db);
      const cookie = await signInWithGitHub(auth, { githubId: 101, email: 'ada@example.com' });
      const caller = await authenticate(auth, db, new Headers({ cookie }));
      expect(caller?.kind).toBe('web');
      expect(caller?.device).toMatchObject({
        name: 'Chrome on Windows',
        platform: 'Windows',
        lastSeenAt: T0,
      });
      expect(caller?.permissions.has('devices:manage')).toBe(true);
      const [account] = await db
        .select()
        .from(s.account)
        .where(eq(s.account.userId, caller?.user.id ?? ''));
      expect(account?.providerId).toBe('github');
      expect(account?.accessToken).toBeTruthy();
      expect(account?.accessToken).not.toContain(GITHUB_ACCESS_TOKEN);
    });

    it('the CLI device grant creates a CLI device that can sync but not manage', async () => {
      const db = await freshDb();
      const auth = makeAuth(db);
      const web = await signInWithGitHub(auth, { githubId: 102, email: 'cli@example.com' });
      const token = await deviceGrant(auth, web, {
        'user-agent': 'codefree-cli/0.1.0 (linux; x64)',
        [DEVICE_NAME_HEADER]: 'build box',
      });
      expect(token.status, await token.clone().text()).toBe(200);
      const { access_token } = (await token.json()) as { access_token: string };
      const caller = await authenticate(auth, db, bearer(access_token));
      expect(caller?.kind).toBe('cli');
      expect(caller?.device).toMatchObject({ name: 'build box', platform: 'Linux' });
      expect([...(caller?.permissions ?? [])].sort()).toEqual(['devices:read', 'sync']);
    });

    it('a full account refuses another CLI device, but the browser can still sign in', async () => {
      const db = await freshDb();
      const auth = makeAuth(db);
      const web = await signInWithGitHub(auth, { githubId: 103, email: 'full@example.com' });
      const userId = (await authenticate(auth, db, new Headers({ cookie: web })))?.user.id ?? '';
      await addDevices(db, userId, 9);
      expect(await activeDeviceCount(db, userId)).toBe(10);
      const refused = await deviceGrant(auth, web);
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain('already has 10 devices');
      expect(await activeDeviceCount(db, userId)).toBe(10);
      const again = await signInWithGitHub(auth, { githubId: 103, email: 'full@example.com' });
      expect((await authenticate(auth, db, new Headers({ cookie: again })))?.kind).toBe('web');
    });

    it('IDE connect: a single-use code, bound to state and PKCE, gives the editor its own session', async () => {
      const db = await freshDb();
      const auth = makeAuth(db);
      const web = await signInWithGitHub(auth, { githubId: 104, email: 'ide@example.com' });
      const userId = (await authenticate(auth, db, new Headers({ cookie: web })))?.user.id ?? '';
      const challenge = await pkceChallenge(verifier);
      const { code, expiresAt } = await startConnect(db, { userId, state: STATE, challenge, now: T0 });
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
      expect(expiresAt).toBe(T0 + 10 * 60_000);
      const [stored] = await db.select().from(s.connectCode);
      expect(stored?.codeHash).not.toContain(code);

      const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`;
      const session = await exchangeConnect(db, auth, {
        code: typed,
        state: STATE,
        verifier,
        now: T0 + 5_000,
        userAgent: 'codefree-vscode/0.1.0 (darwin; arm64)',
      });
      const caller = await authenticate(auth, db, bearer(session.token));
      expect(caller?.kind).toBe('vscode');
      expect(caller?.device).toMatchObject({ id: session.deviceId, name: 'VS Code on macOS' });
      expect(
        await codefreeError(exchangeConnect(db, auth, { code, state: STATE, verifier, now: T0 + 6_000 })),
      ).toBe('unauthorized');
    });

    it('IDE connect refuses a wrong verifier (burning the code), a wrong state, an expired code and bad input', async () => {
      const db = await freshDb();
      const auth = makeAuth(db);
      const web = await signInWithGitHub(auth, { githubId: 105, email: 'ide2@example.com' });
      const userId = (await authenticate(auth, db, new Headers({ cookie: web })))?.user.id ?? '';
      const challenge = await pkceChallenge(verifier);
      const start = () => startConnect(db, { userId, state: STATE, challenge, now: T0 });

      const a = await start();
      const wrongVerifier = `${verifier.slice(0, -1)}X`;
      expect(
        await codefreeError(
          exchangeConnect(db, auth, { code: a.code, state: STATE, verifier: wrongVerifier, now: T0 }),
        ),
      ).toBe('unauthorized');
      expect(
        await codefreeError(exchangeConnect(db, auth, { code: a.code, state: STATE, verifier, now: T0 })),
      ).toBe('unauthorized');

      const b = await start();
      expect(
        await codefreeError(
          exchangeConnect(db, auth, { code: b.code, state: 'another-state-0123456789', verifier, now: T0 }),
        ),
      ).toBe('unauthorized');

      const c = await start();
      expect(
        await codefreeError(
          exchangeConnect(db, auth, { code: c.code, state: STATE, verifier, now: T0 + 10 * 60_000 }),
        ),
      ).toBe('unauthorized');

      expect(await codefreeError(startConnect(db, { userId, state: 'short', challenge, now: T0 }))).toBe(
        'invalid_request',
      );
      expect(await codefreeError(startConnect(db, { userId, state: STATE, challenge: 'abc', now: T0 }))).toBe(
        'invalid_request',
      );
      const d = await start();
      expect(
        await codefreeError(
          exchangeConnect(db, auth, { code: 'NOT-A-CODE!', state: STATE, verifier, now: T0 }),
        ),
      ).toBe('invalid_request');
      expect(
        await codefreeError(
          exchangeConnect(db, auth, { code: d.code, state: STATE, verifier: 'short', now: T0 }),
        ),
      ).toBe('invalid_request');

      await addDevices(db, userId, 9);
      expect(
        await codefreeError(exchangeConnect(db, auth, { code: d.code, state: STATE, verifier, now: T0 })),
      ).toBe('quota_exceeded');
    });

    it('limits new accounts per network per day, without storing the IP', async () => {
      const db = await freshDb();
      // Three sign-ins from one address: Better Auth's own limit is 3 per 10 seconds per IP.
      const auth = makeAuth(db, { maxSignupsPerIpPerDay: 1 });
      const ip = '198.51.100.23';
      const first = await githubCallback(auth, { githubId: 201, email: 'new201@example.com', ip });
      expect(cookiesFrom(first)).toContain('session_token');
      const second = await githubCallback(auth, { githubId: 202, email: 'new202@example.com', ip });
      expect(second.status).toBe(302);
      expect(cookiesFrom(second)).not.toContain('session_token');
      expect(second.headers.get('location')).toMatch(/error/);
      // A returning user from the same network still gets in.
      const back = await githubCallback(auth, { githubId: 201, email: 'new201@example.com', ip });
      expect(cookiesFrom(back)).toContain('session_token');
      const keys = (await db.select().from(s.rateCounter)).map((r) => r.key).join(' ');
      expect(keys).toMatch(/^signup:[0-9a-f]{32}/);
      expect(keys).not.toContain(ip);
    });

    it('devices: last seen at most hourly, renamed by their owner, and revoked at once', async () => {
      const db = await freshDb();
      const auth = makeAuth(db);
      const web = await signInWithGitHub(auth, { githubId: 106, email: 'dev@example.com' });
      const token = await deviceGrant(auth, web);
      const { access_token } = (await token.json()) as { access_token: string };
      const cli = await authenticate(auth, db, bearer(access_token));
      const userId = cli?.user.id ?? '';
      const deviceId = cli?.device?.id ?? '';

      await touchDevice(db, deviceId, T0 + LAST_SEEN_INTERVAL_MS / 2);
      expect((await listDevices(db, userId)).find((d) => d.id === deviceId)?.lastSeenAt).toBe(T0);
      await touchDevice(db, deviceId, T0 + LAST_SEEN_INTERVAL_MS + 1);
      expect((await listDevices(db, userId)).find((d) => d.id === deviceId)?.lastSeenAt).toBe(
        T0 + LAST_SEEN_INTERVAL_MS + 1,
      );

      expect(await renameDevice(db, userId, deviceId, '  laptop  ')).toBe(true);
      expect(await renameDevice(db, 'someone-else', deviceId, 'mine now')).toBe(false);
      expect((await listDevices(db, userId)).find((d) => d.id === deviceId)?.name).toBe('laptop');

      expect(await revokeDevice(db, 'someone-else', deviceId, T0)).toBe(false);
      expect(await revokeDevice(db, userId, deviceId, T0)).toBe(true);
      expect(await authenticate(auth, db, bearer(access_token))).toBeUndefined();
      expect((await listDevices(db, userId)).map((d) => d.kind)).toEqual(['web']);
      expect(await revokeDevice(db, userId, deviceId, T0)).toBe(false);
    });
  });
}
