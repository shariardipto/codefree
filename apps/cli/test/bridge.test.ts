// SPDX-License-Identifier: Apache-2.0
// `codefree bridge --stdio` (doc/07-clients.md, desktop): the desktop app's account calls go through the CLI, which
// adds its session. The token never appears in an answer; only /api/v1/* is reachable; signed out, nothing is sent.
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { readLines } from '../src/io.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

/** Starts the bridge on a device and returns a way to ask it one line at a time. */
function open(device: ReturnType<typeof world.device>) {
  const toBridge = new PassThrough();
  const fromBridge = new PassThrough();
  device.services.stdio = { lines: readLines(toBridge), write: (text) => fromBridge.write(text) };
  const done = device.run('bridge', '--stdio').finally(() => fromBridge.end());
  const answers = readLines(fromBridge)[Symbol.asyncIterator]();
  const seen: string[] = [];
  const ask = async (request: object | string) => {
    toBridge.write(`${typeof request === 'string' ? request : JSON.stringify(request)}\n`);
    const { value } = await answers.next();
    seen.push(value as string);
    return JSON.parse(value as string) as Record<string, unknown>;
  };
  return { ask, seen, close: () => toBridge.end(), done };
}

describe('codefree bridge --stdio', () => {
  it('gives the desktop app one gateway token at a time, for the gateway only, with no server call', async () => {
    const d = world.device({ interactive: false });
    expect(await d.run('whoami')).toBe(0); // signed in first: that one talks to the server
    const sent: string[] = [];
    const fetchFn = d.services.fetch;
    d.services.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(String(input instanceof Request ? input.url : input));
      return fetchFn(input, init);
    }) as typeof fetch;
    const bridge = open(d);
    const first = await bridge.ask({ id: 1, kind: 'gateway' });
    expect(first).toMatchObject({
      id: 1,
      url: 'http://127.0.0.1:4141/v1',
      token: expect.stringMatching(/^cfk_/),
    });
    const second = await bridge.ask({ id: 2, kind: 'gateway' });
    expect(second.token).not.toBe(first.token);
    bridge.close();
    expect(await bridge.done).toBe(0);
    // The newer one replaced the older one.
    expect(await d.run('tokens', 'list', '--json')).toBe(0);
    const tokens = d.io.json<Array<{ tool: string; revoked: boolean }>>();
    expect(tokens.filter((t) => t.tool === 'desktop').map((t) => t.revoked)).toEqual([true, false]);
    expect(sent).toEqual([]);
  });

  it('hands the desktop app the signed catalog it keeps, and never a copy that fails the check', async () => {
    const d = world.device({ interactive: false });
    const bridge = open(d);
    expect(await bridge.ask({ id: 'c', kind: 'catalog' })).toEqual({
      id: 'c',
      body: world.catalog.body,
      signature: world.catalog.sig,
    });
    bridge.close();
    expect(await bridge.done).toBe(0);

    // A tampered signature: the CLI keeps no good copy, so it hands on nothing (the app then serves a 404).
    const good = { ...world.catalog };
    world.catalog.sig = `${good.sig.startsWith('A') ? 'B' : 'A'}${good.sig.slice(1)}`;
    try {
      const fresh = open(world.device({ interactive: false }));
      expect(await fresh.ask({ id: 'd', kind: 'catalog' })).toEqual({ id: 'd' });
      fresh.close();
      expect(await fresh.done).toBe(0);
    } finally {
      Object.assign(world.catalog, good);
    }
  });

  it('answers signed out without asking the server', async () => {
    const d = world.device({ interactive: false, signedIn: false });
    const sent: string[] = [];
    const fetchFn = d.services.fetch;
    d.services.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(String(input instanceof Request ? input.url : input));
      return fetchFn(input, init);
    }) as typeof fetch;
    const bridge = open(d);
    expect(await bridge.ask({ id: 1, kind: 'session' })).toMatchObject({ id: 1, signedIn: false });
    const answer = await bridge.ask({ id: 2, kind: 'api', method: 'GET', path: '/api/v1/bootstrap' });
    expect(answer).toMatchObject({ id: 2, status: 401 });
    expect(JSON.parse(answer.body as string)).toMatchObject({ error: { code: 'unauthenticated' } });
    expect(sent).toEqual([]);
    bridge.close();
    expect(await bridge.done).toBe(0);
  });

  it("makes the account's calls with the CLI's session, and never shows the token", async () => {
    const webToken = await world.seedAccount('u-bridge', 'grace@example.com');
    const d = world.device({ webToken });
    expect(await d.run('login', '--json')).toBe(0);
    const token = await d.services.secrets.get('session');
    expect(token).toBeTruthy();

    const bridge = open(d);
    expect(await bridge.ask({ id: 'a', kind: 'session' })).toMatchObject({ id: 'a', signedIn: true });
    const me = await bridge.ask({ id: 'b', kind: 'api', method: 'GET', path: '/api/v1/bootstrap' });
    expect(me).toMatchObject({
      id: 'b',
      status: 200,
      headers: { 'content-type': expect.stringMatching(/json/) },
    });
    expect(JSON.parse(me.body as string)).toMatchObject({ account: { email: 'grace@example.com' } });
    for (const line of bridge.seen) expect(line).not.toContain(token as string);
    bridge.close();
    await bridge.done;
  });

  it('reaches only the account API, and refuses what is not a request', async () => {
    const d = world.device({ interactive: false });
    const bridge = open(d);
    for (const path of [
      '/api/auth/sign-out',
      '/api/v1/../auth/sign-out',
      'https://evil.example/api/v1/bootstrap',
      '//evil.example/api/v1/bootstrap',
      '/v1/bootstrap',
    ])
      expect(
        (await bridge.ask({ id: path, kind: 'api', method: 'POST', path, body: '{}' })).status,
        path,
      ).toBe(403);
    expect(
      (await bridge.ask({ id: 3, kind: 'api', method: 'TRACE', path: '/api/v1/bootstrap' })).status,
    ).toBe(400);
    expect(
      (await bridge.ask({ id: 4, kind: 'api', method: 'PUT', path: '/api/v1/settings', body: {} })).status,
    ).toBe(400);
    expect((await bridge.ask('not json')).status).toBe(400);
    bridge.close();
    await bridge.done;
  });

  it('needs --stdio', async () => {
    const d = world.device({ interactive: false });
    expect(await d.run('bridge')).toBe(2);
  });

  it('passes on only the settings versions (If-Match, If-None-Match), and the ETag back', async () => {
    const webToken = await world.seedAccount('u-bridge-h', 'versions@example.com');
    const d = world.device({ webToken });
    expect(await d.run('login', '--json')).toBe(0);
    const seen: Request[] = [];
    const fetchFn = d.services.fetch;
    d.services.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      seen.push(request.clone());
      return fetchFn(request);
    }) as typeof fetch;
    const bridge = open(d);
    const empty = { format: 1, connections: [], profiles: [], aliases: [], mcp_servers: [], preferences: {} };
    const put = await bridge.ask({
      id: 1,
      kind: 'api',
      method: 'PUT',
      path: '/api/v1/settings',
      body: JSON.stringify({ settings: empty }),
      headers: { 'if-match': '"0"', authorization: 'Bearer not-yours', 'x-forwarded-for': '203.0.113.9' },
    });
    expect(put).toMatchObject({ id: 1, status: 200, headers: { etag: '"1"' } });
    const sent = seen.find((r) => r.method === 'PUT' && r.url.endsWith('/api/v1/settings'));
    expect(sent?.headers.get('if-match')).toBe('"0"');
    expect(sent?.headers.get('x-forwarded-for')).toBeNull();
    expect(sent?.headers.get('authorization')).not.toBe('Bearer not-yours');
    // Anything but a version is dropped: the read is a full answer, not a 304.
    const read = await bridge.ask({
      id: 2,
      kind: 'api',
      method: 'GET',
      path: '/api/v1/settings',
      headers: { 'if-none-match': '"1" , <script>' },
    });
    expect(read).toMatchObject({ id: 2, status: 200 });
    bridge.close();
    expect(await bridge.done).toBe(0);
  });
});

describe('the tray’s stats and the local API key (ADR-050)', () => {
  it('gives today’s numbers and one API key for apps, kept until rotated, and only signed in', async () => {
    const out = world.device({ interactive: false, signedIn: false });
    const closed = open(out);
    expect(await closed.ask({ id: 1, kind: 'stats' })).toMatchObject({ id: 1, status: 401 });
    expect(await closed.ask({ id: 2, kind: 'apiKey' })).toMatchObject({ id: 2, status: 401 });
    closed.close();

    const d = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
    expect(await d.run('providers', 'add', 'groq', '--key-stdin')).toBe(0);
    expect(await d.run('chat', 'hello', '--model', 'groq/qwen-coder', '--json')).toBe(0);
    expect(await d.run('apikey', '--json')).toBe(0);
    const first = d.io.json<{ base_url: string; key: string }>();
    expect(first).toMatchObject({
      base_url: 'http://127.0.0.1:4141/v1',
      key: expect.stringMatching(/^cfk_/),
    });
    expect(await d.run('apikey', '--json')).toBe(0);
    expect(d.io.json()).toEqual(first); // the same key, shown again

    const bridge = open(d);
    expect(await bridge.ask({ id: 3, kind: 'stats' })).toMatchObject({
      id: 3,
      requests: 1,
      failures: 0,
      success_rate: 1,
      last_model: 'groq/qwen-coder',
    });
    expect(await bridge.ask({ id: 4, kind: 'apiKey' })).toMatchObject({ key: first.key });
    const rotated = await bridge.ask({ id: 5, kind: 'apiKey', rotate: true });
    expect(rotated.key).not.toBe(first.key);
    bridge.close();
    expect(await d.run('tokens', 'list', '--json')).toBe(0);
    const apps = d.io.json<Array<{ tool: string; revoked: boolean }>>().filter((t) => t.tool === 'apps');
    expect(apps.map((t) => t.revoked)).toEqual([true, false]);
  });
});
