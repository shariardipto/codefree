// SPDX-License-Identifier: Apache-2.0
// Signing the editor in against the real API in-process (doc/05-accounts-sync.md; doc/02-architecture.md, F6): the
// web app approves the editor's PKCE request, the editor exchanges the code from its URI handler (or pasted) for a
// session of its own, kept in SecretStorage, and refuses links it didn't start.
import { createApp, createNodeDeps } from '@codefree/api';
import { serverSchema as s } from '@codefree/db';
import { afterAll, describe, expect, it } from 'vitest';
import { Connect, ConnectError, resolveServer, SESSION_KEY, type SecretStore, s256 } from '../src/index.js';

const API = 'http://api.test';
const deps = createNodeDeps({
  dbPath: ':memory:',
  secret: 'test-secret-0123456789-0123456789-0123456789',
  baseURL: API,
  github: { clientId: 'gh', clientSecret: 'gh-secret' },
});
const app = createApp(() => deps);
afterAll(() => deps.close());
const api = (async (input: RequestInfo | URL, init?: RequestInit) =>
  app.request(new Request(input, init))) as typeof fetch;

/** A signed-in browser: a user with a web session, as signing in on the website makes. */
async function webSession(userId: string, email: string): Promise<string> {
  const now = new Date();
  await deps.db
    .insert(s.user)
    .values({ id: userId, name: 'Ada', email, emailVerified: true, createdAt: now, updatedAt: now });
  await deps.db.insert(s.session).values({
    id: `s-${userId}`,
    userId,
    token: `web-${userId}`,
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: now,
    updatedAt: now,
  });
  await deps.db.insert(s.device).values({
    id: `web-dev-${userId}`,
    userId,
    sessionId: `s-${userId}`,
    kind: 'web',
    name: 'Browser',
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
  });
  return `web-${userId}`;
}

/** What the web page at /connect/vscode does: start the connect, and show the code and the editor link. */
async function approveInBrowser(pageUrl: string, webToken: string) {
  const page = new URL(pageUrl);
  const res = await api(`${API}/api/v1/connect/start`, {
    method: 'POST',
    headers: { authorization: `Bearer ${webToken}`, origin: API, 'content-type': 'application/json' },
    body: JSON.stringify({
      state: page.searchParams.get('state'),
      challenge: page.searchParams.get('challenge'),
    }),
  });
  expect(res.status).toBe(200);
  const { code } = (await res.json()) as { code: string };
  return { code, query: `code=${code}&state=${page.searchParams.get('state')}` };
}

class MemorySecrets implements SecretStore {
  readonly values = new Map<string, string>();
  async get(key: string) {
    return this.values.get(key);
  }
  async store(key: string, value: string) {
    this.values.set(key, value);
  }
  async delete(key: string) {
    this.values.delete(key);
  }
}

const me = (token: string) => api(`${API}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } });

describe('signing the editor in', () => {
  it('gets a session of its own through the URI handler, kept in SecretStorage', async () => {
    const webToken = await webSession('u1', 'ada@example.com');
    const secrets = new MemorySecrets();
    const connect = new Connect({ secrets, fetch: api, editor: 'vscode', deviceName: 'VS Code on Linux' });
    const page = await connect.begin(API);
    const url = new URL(page);
    expect(url.origin + url.pathname).toBe(`${API}/connect/vscode`);
    expect(url.searchParams.get('editor')).toBeNull();
    expect(url.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(connect.waiting).toBe(true);

    const { query } = await approveInBrowser(page, webToken);
    const session = await connect.finishFromUri(query);
    expect(session).toMatchObject({ server: API, token: expect.any(String), deviceId: expect.any(String) });
    expect(JSON.parse(secrets.values.get(SESSION_KEY) ?? '{}')).toEqual(session);
    expect(connect.waiting).toBe(false);
    expect(await connect.account()).toEqual({ email: 'ada@example.com', name: 'Ada' });

    // The device list shows it as an editor, named as the extension asked.
    const devices = (await (
      await api(`${API}/api/v1/devices`, { headers: { authorization: `Bearer ${session.token}` } })
    ).json()) as { devices: Array<{ id: string; kind: string; name: string }> };
    expect(devices.devices.find((d) => d.id === session.deviceId)).toMatchObject({
      kind: 'vscode',
      name: expect.stringContaining('VS Code'),
    });

    // Signing out ends the session on the server too.
    await connect.signOut();
    expect(secrets.values.has(SESSION_KEY)).toBe(false);
    expect((await me(session.token)).status).toBe(401);
  });

  it('finishes with a pasted code, and asks the web app for the editor it runs in', async () => {
    const webToken = await webSession('u2', 'lin@example.com');
    const connect = new Connect({ secrets: new MemorySecrets(), fetch: api, editor: 'vscode-insiders' });
    const page = await connect.begin(API);
    expect(new URL(page).searchParams.get('editor')).toBe('vscode-insiders');
    const { code } = await approveInBrowser(page, webToken);
    const pasted = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
    expect(await connect.finishWithCode(pasted)).toMatchObject({ server: API });
    expect(await connect.account()).toMatchObject({ email: 'lin@example.com' });
  });

  it('refuses a link it did not start, a used code and a stale sign-in', async () => {
    const webToken = await webSession('u3', 'eve@example.com');
    let now = Date.now();
    const calls: string[] = [];
    const counting = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      return api(input, init);
    }) as typeof fetch;
    const connect = new Connect({ secrets: new MemorySecrets(), fetch: counting, now: () => now });

    // No sign-in started: a link from anywhere is refused without asking the server.
    await expect(connect.finishFromUri('code=ABCD2345&state=attacker-state-0123456789')).rejects.toThrow(
      /No sign-in is waiting/,
    );
    const page = await connect.begin(API);
    const { code, query } = await approveInBrowser(page, webToken);
    // Someone else's link (their state) while ours waits: refused, and ours still waits.
    await expect(connect.finishFromUri(`code=${code}&state=someone-elses-state-0123`)).rejects.toThrow(
      /another sign-in/,
    );
    expect(calls).toEqual([]);
    expect(connect.waiting).toBe(true);

    await connect.finishFromUri(query);
    // The same code again, for a new sign-in: the server has burned it.
    const again = await connect.begin(API);
    const state = new URL(again).searchParams.get('state');
    await expect(connect.finishFromUri(`code=${code}&state=${state}`)).rejects.toThrow(ConnectError);

    // Ten minutes on, the sign-in has lapsed.
    await connect.begin(API);
    now += 11 * 60 * 1000;
    expect(connect.waiting).toBe(false);
    await expect(connect.finishWithCode(code)).rejects.toThrow(/No sign-in is waiting/);
  });

  it('forgets a session the server no longer knows', async () => {
    const secrets = new MemorySecrets();
    await secrets.store(
      SESSION_KEY,
      JSON.stringify({ server: API, token: 'revoked', deviceId: 'd', expiresAt: 0 }),
    );
    const connect = new Connect({ secrets, fetch: api });
    expect(await connect.account()).toBeUndefined();
    expect(secrets.values.has(SESSION_KEY)).toBe(false);
  });

  it('uses the S256 challenge of its verifier', async () => {
    // RFC 7636, appendix B.
    expect(await s256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});

describe('which server', () => {
  it('takes the setting, then the discovery file, then the default', async () => {
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    expect(await resolveServer('https://codefree.example.org/some/path', offline)).toBe(
      'https://codefree.example.org',
    );
    expect(await resolveServer('http://localhost:8787', offline)).toBe('http://localhost:8787');
    await expect(resolveServer('http://codefree.example.org', offline)).rejects.toThrow(/https/);
    const discovery = (async () =>
      Response.json({
        version: 1,
        api: 'https://api.codefree.example',
        catalog: 'https://api.codefree.example/catalog/v1/catalog.json',
        catalog_mirror: 'https://mirror.example/catalog.json',
        min_client: '0.0.0',
        notice: null,
      })) as typeof fetch;
    expect(await resolveServer('', discovery)).toBe('https://api.codefree.example');
    expect(await resolveServer(undefined, offline)).toMatch(/^https:\/\//);
  });
});
