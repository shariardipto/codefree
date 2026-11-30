// SPDX-License-Identifier: Apache-2.0
// Pairing a web page with the local gateway (doc/07-clients.md, Playground; doc/10-security.md). Any page may ask;
// nothing is allowed until the user approves in the terminal; the token reaches the asking page once, and works only
// from that page.
import { describe, expect, it } from 'vitest';
import { MemoryHealthStore } from '../src/index.js';
import {
  createGateway,
  GatewayError,
  generateToolToken,
  hashToken,
  MAX_PENDING,
  MemoryPairing,
  PAIR_TTL_MS,
  pairableOrigin,
  type ToolToken,
} from '../src/server/index.js';

const PORT = 4141;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'admin-secret';
const PAGE = 'https://codefree.example';

/** Tokens as the CLI keeps them: hashes, with the paired origin. */
function tokenStore() {
  const tokens = new Map<string, ToolToken>();
  const minted: string[] = [];
  return {
    tokens,
    minted,
    async mint(origin: string) {
      const token = generateToolToken();
      tokens.set(await hashToken(token), { tool: 'web', profile: null, scopes: ['gateway'], origin });
      minted.push(origin);
      return token;
    },
    async origins() {
      return [...tokens.values()].filter((t) => t.origin && !t.revokedAt).map((t) => t.origin as string);
    },
  };
}

describe('pairableOrigin', () => {
  it('takes a web page origin only', () => {
    expect(pairableOrigin(PAGE)).toBe(true);
    expect(pairableOrigin('http://localhost:5173')).toBe(true);
    expect(pairableOrigin('app://codefree')).toBe(true);
    for (const bad of [
      null,
      '',
      'null',
      'file://',
      'chrome-extension://abc',
      'app://other',
      'app://codefree/',
      `${PAGE}/path`,
      'not a url',
    ])
      expect(pairableOrigin(bad)).toBe(false);
  });
});

describe('MemoryPairing', () => {
  it('mints a token only on approval, and hands it to the asking origin once', async () => {
    const store = tokenStore();
    const pairing = new MemoryPairing(store, () => 0);
    const r = await pairing.request(PAGE, 0);
    expect(r.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(await pairing.pending(0)).toEqual([r]);
    expect(await pairing.poll(r.id, PAGE, 1)).toEqual({ state: 'pending' });
    expect(store.minted).toEqual([]);

    expect(await pairing.approve(r.id, 2)).toBe(true);
    expect(store.minted).toEqual([PAGE]);
    expect(await pairing.pending(2)).toEqual([]);
    expect(await pairing.poll(r.id, 'https://evil.example', 3)).toEqual({ state: 'gone' });
    const got = await pairing.poll(r.id, PAGE, 3);
    expect(got).toMatchObject({ state: 'approved', token: expect.stringMatching(/^cfk_/) });
    expect(await pairing.poll(r.id, PAGE, 4)).toEqual({ state: 'gone' });
    expect(await pairing.origins()).toEqual([PAGE]);
  });

  it('forgets denied and expired requests, and caps how many wait', async () => {
    const store = tokenStore();
    const pairing = new MemoryPairing(store, () => 0);
    const denied = await pairing.request(PAGE, 0);
    expect(await pairing.deny(denied.id)).toBe(true);
    expect(await pairing.approve(denied.id, 1)).toBe(false);
    expect(await pairing.poll(denied.id, PAGE, 1)).toEqual({ state: 'gone' });

    const late = await pairing.request(PAGE, 0);
    expect(await pairing.approve(late.id, PAIR_TTL_MS)).toBe(false);
    expect(await pairing.poll(late.id, PAGE, PAIR_TTL_MS)).toEqual({ state: 'gone' });
    expect(store.minted).toEqual([]);

    for (let i = 0; i < MAX_PENDING; i++) await pairing.request(PAGE, PAIR_TTL_MS);
    await expect(pairing.request(PAGE, PAIR_TTL_MS)).rejects.toBeInstanceOf(GatewayError);
    expect(await pairing.request(PAGE, 2 * PAIR_TTL_MS)).toBeDefined();
  });
});

describe('pairing through the gateway', () => {
  function gateway(withPairing = true) {
    const store = tokenStore();
    const pairing = new MemoryPairing(store);
    const handler = createGateway({
      port: PORT,
      adminToken: ADMIN,
      tokens: { lookup: async (h) => store.tokens.get(h) },
      resolver: {
        resolve: async () => ({ upstreams: [], policy: { strategy: 'ordered' } }),
        models: async () => ['m'],
      },
      health: new MemoryHealthStore(),
      ...(withPairing ? { pairing } : {}),
    });
    const call = (
      path: string,
      init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
    ) =>
      handler(
        new Request(`${BASE}${path}`, {
          method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
          headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json', ...init.headers },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        }),
      );
    const admin = { authorization: `Bearer ${ADMIN}` };
    return { call, admin, store };
  }

  it('pairs a page the user approves, and its token works only from that page', async () => {
    const { call, admin, store } = gateway();
    const preflight = await call('/pair/request', {
      method: 'OPTIONS',
      headers: { origin: PAGE, 'access-control-request-private-network': 'true' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(PAGE);
    expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');

    const asked = await call('/pair/request', { method: 'POST', headers: { origin: PAGE } });
    expect(asked.status).toBe(200);
    expect(asked.headers.get('access-control-allow-origin')).toBe(PAGE);
    const { id, code } = (await asked.json()) as { id: string; code: string };
    expect((await (await call(`/pair/${id}`, { headers: { origin: PAGE } })).json()).state).toBe('pending');
    // Before approval the page is just another origin.
    expect((await call('/v1/models', { headers: { origin: PAGE } })).status).toBe(403);

    const listed = await (await call('/local/pairs', { headers: admin })).json();
    expect(listed.pending).toEqual([expect.objectContaining({ id, code, origin: PAGE })]);
    expect((await call('/local/pairs/approve', { headers: admin, body: { id } })).status).toBe(200);
    expect(store.minted).toEqual([PAGE]);

    const reply = (await (await call(`/pair/${id}`, { headers: { origin: PAGE } })).json()) as {
      token: string;
    };
    const bearer = { authorization: `Bearer ${reply.token}` };
    const ok = await call('/v1/models', { headers: { ...bearer, origin: PAGE } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(PAGE);
    // Another page can't use it, and neither can a program that read it off the page.
    expect(
      (await call('/v1/models', { headers: { ...bearer, origin: 'https://evil.example' } })).status,
    ).toBe(403);
    const outside = await call('/v1/models', { headers: bearer });
    expect(outside.status).toBe(403);
    expect(await outside.json()).toMatchObject({
      error: { message: "This token isn't paired with this page." },
    });
  });

  it('lets only pages ask, only the user answer, and nothing through when pairing is off', async () => {
    const { call, admin } = gateway();
    expect((await call('/pair/request', { method: 'POST' })).status).toBe(403);
    expect((await call('/pair/request', { method: 'POST', headers: { origin: 'null' } })).status).toBe(403);
    expect((await call('/local/pairs')).status).toBe(401);
    expect((await call('/local/pairs/approve', { body: { id: 'x' } })).status).toBe(401);
    expect((await call('/local/pairs/approve', { headers: admin, body: {} })).status).toBe(400);

    const asked = await call('/pair/request', { method: 'POST', headers: { origin: PAGE } });
    const { id } = (await asked.json()) as { id: string };
    expect(await (await call('/local/pairs/deny', { headers: admin, body: { id } })).json()).toEqual({
      denied: true,
    });
    expect(await (await call(`/pair/${id}`, { headers: { origin: PAGE } })).json()).toEqual({
      state: 'gone',
    });

    const off = gateway(false);
    expect((await off.call('/pair/request', { method: 'POST', headers: { origin: PAGE } })).status).toBe(404);
    expect((await off.call('/local/pairs', { headers: off.admin })).status).toBe(404);
  });
});
