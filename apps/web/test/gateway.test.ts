// SPDX-License-Identifier: Apache-2.0
// The Playground through the local gateway, in a real browser (doc/07-clients.md, Playground; doc/04-gateway.md,
// Pairing). A real gateway listens on loopback with a fixture provider behind it: the page pairs, the user approves
// as `codefree gateway pair` does, answers stream through the gateway, and a revoked token or another origin gets
// nothing. Plus Q10: Chrome's Local Network Access asks before a public page reaches the gateway.
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { MemoryHealthStore } from '@codefree/gateway-core';
import {
  createGateway,
  generateToolToken,
  hashToken,
  MemoryPairing,
  type ToolToken,
} from '@codefree/gateway-core/server';
import { serve } from '@hono/node-server';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createVaultIn, createWebWorld, routeGitHubAuthorize, signInWithGitHub } from './world.js';

const PASSPHRASE = 'harbor violet copper lantern 77';
const ADMIN = 'gateway-admin-test';
const ANSWER = 'Paris is sunny at 21°C.';
const SSE = readFileSync(
  new URL('../../../packages/canonical/test/fixtures/stream.openai-chat.sse', import.meta.url),
  'utf8',
);

let world: Awaited<ReturnType<typeof createWebWorld>>;
let gatewayServer: ReturnType<typeof serve>;
let gatewayUrl = '';
const tokens = new Map<string, ToolToken>();
/** What reached the gateway, and how it answered. */
const log: Array<{
  method: string;
  path: string;
  origin: string | null;
  auth: string | null;
  status: number;
}> = [];
let providerCalls = 0;

/** `codefree gateway pair` through the admin API, as the CLI does once the user typed the code. */
async function approve(code: string): Promise<string> {
  const admin = { authorization: `Bearer ${ADMIN}`, host: new URL(gatewayUrl).host };
  const { pending } = (await (await fetch(`${gatewayUrl}/local/pairs`, { headers: admin })).json()) as {
    pending: Array<{ id: string; origin: string; code: string }>;
  };
  const request = pending.find((r) => r.code === code);
  if (!request) throw new Error(`no request with code ${code}`);
  await fetch(`${gatewayUrl}/local/pairs/approve`, {
    method: 'POST',
    headers: { ...admin, 'content-type': 'application/json' },
    body: JSON.stringify({ id: request.id }),
  });
  return request.origin;
}

/** A fetch from the page to the gateway: `answered` if the browser let the page read the answer. */
const fromPage = (page: Page, path: string, init: { method?: string; token?: string } = {}) =>
  page.evaluate(
    async ({ url, method, token }) => {
      try {
        const res = await fetch(url, {
          method: method ?? 'GET',
          ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
        });
        return `answered ${res.status}`;
      } catch {
        return 'blocked';
      }
    },
    { url: `${gatewayUrl}${path}`, ...init },
  );

beforeAll(async () => {
  world = await createWebWorld();
  let handler: (request: Request) => Promise<Response> = async () =>
    new Response('starting', { status: 503 });
  gatewayServer = serve({
    fetch: async (request: Request) => {
      const response = await handler(request);
      log.push({
        method: request.method,
        path: new URL(request.url).pathname,
        origin: request.headers.get('origin'),
        auth: request.headers.get('authorization'),
        status: response.status,
      });
      return response;
    },
    port: 0,
    hostname: '127.0.0.1',
  });
  await once(gatewayServer, 'listening');
  const port = (gatewayServer.address() as AddressInfo).port;
  gatewayUrl = `http://127.0.0.1:${port}`;
  const pairing = new MemoryPairing({
    mint: async (origin, at) => {
      const token = generateToolToken();
      tokens.set(await hashToken(token), { tool: 'web', profile: null, scopes: ['gateway'], origin });
      void at;
      return token;
    },
    origins: async () =>
      [...tokens.values()].filter((t) => t.origin && !t.revokedAt).map((t) => t.origin as string),
  });
  handler = createGateway({
    port,
    adminToken: ADMIN,
    tokens: { lookup: async (hash) => tokens.get(hash) },
    pairing,
    resolver: {
      resolve: async () => ({
        upstreams: [
          {
            route: { keyId: 'k1', provider: 'deepinfra', model: 'gpt-x', contextWindow: 128_000 },
            endpoint: {
              protocol: 'openai-chat',
              baseUrl: 'https://api.provider.example/v1',
              auth: { type: 'bearer' },
            },
            apiKey: async () => 'provider-key',
          },
        ],
        policy: { strategy: 'ordered' },
      }),
      models: async () => ['codefree/coding'],
    },
    health: new MemoryHealthStore(),
    // The provider behind the gateway, which the browser never reaches itself.
    fetch: (async () => {
      providerCalls++;
      return new Response(SSE, { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch,
  });
}, 180_000);

afterAll(async () => {
  gatewayServer?.close();
  await world?.close();
});

describe('the Playground through the local gateway', () => {
  it('pairs, sends through the gateway, and is refused after the token is revoked', async () => {
    const context = await world.browser.newContext();
    await routeGitHubAuthorize(context);
    const problems: string[] = [];
    await context.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => {
        console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`);
      });
    });
    const page = await context.newPage();
    page.on('console', (m) => {
      if (m.text().startsWith('CSP violation')) problems.push(m.text());
    });

    await page.goto(world.origin);
    await signInWithGitHub(page);
    await page.getByRole('heading', { name: 'Create your vault' }).waitFor();
    await createVaultIn(page, PASSPHRASE);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Playground' }).click();
    await page.getByRole('heading', { name: 'Playground', exact: true }).waitFor();

    // Before pairing, the gateway gives this page nothing.
    expect(await fromPage(page, '/v1/models')).toBe('blocked');

    await page.getByLabel('Gateway port').fill(new URL(gatewayUrl).port);
    await page.getByRole('button', { name: 'Pair with the gateway' }).click();
    const code = ((await page.getByLabel('Pairing code').textContent()) ?? '').trim();
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(await approve(code)).toBe(world.origin);
    await page.getByText(`Paired with the gateway on port ${new URL(gatewayUrl).port}`).waitFor();

    await page
      .getByLabel('Connection')
      .getByRole('option', { name: 'Local gateway (every connection)' })
      .waitFor({ state: 'attached' });
    await page
      .getByLabel('Model', { exact: true })
      .getByRole('option', { name: 'codefree/coding' })
      .waitFor({ state: 'attached' });
    await page.getByLabel('Message').fill('Weather in Paris?');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByText(ANSWER).waitFor();
    expect(providerCalls).toBe(1);
    const sent = log.find((r) => r.path === '/v1/chat/completions' && r.method === 'POST');
    expect(sent).toMatchObject({ origin: world.origin, status: 200 });
    const token = sent?.auth?.replace(/^Bearer /, '') ?? '';

    // Another origin can't use the token: the gateway refuses it without a CORS answer.
    const other = await context.newPage();
    await other.goto(world.origin.replace('127.0.0.1', 'localhost'));
    expect(await fromPage(other, '/v1/models', { token })).toBe('blocked');
    expect(log.at(-1)).toMatchObject({
      path: '/v1/models',
      origin: expect.stringContaining('localhost'),
      status: 403,
    });
    await other.close();

    // `codefree tokens revoke`: the page is refused, and the Playground says why.
    for (const t of tokens.values()) t.revokedAt = Date.now();
    await page.getByLabel('Message').fill('And tomorrow?');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByText(/no longer accepts this page/).waitFor();
    expect(providerCalls).toBe(1);
    expect(problems).toEqual([]);
    await context.close();
  });

  it('Q10: a public page reaches the gateway only once the browser allows local network access', async () => {
    const webPort = new URL(world.origin).port;
    const channel = process.env.CODEFREE_BROWSER_CHANNEL;
    // Treat the web app's address as public, as it is when deployed.
    const browser = await chromium.launch({
      ...(channel ? { channel } : {}),
      args: [`--ip-address-space-overrides=127.0.0.1:${webPort}=public`],
    });
    try {
      const asked = log.length;
      const denied = await browser.newContext();
      const page = await denied.newPage();
      await page.goto(world.origin);
      expect(await fromPage(page, '/pair/request', { method: 'POST' })).toBe('blocked');
      expect(log.length).toBe(asked); // stopped before it left the browser
      await denied.close();

      const allowed = await browser.newContext();
      await allowed.grantPermissions(['local-network-access'], { origin: world.origin });
      const allowedPage = await allowed.newPage();
      await allowedPage.goto(world.origin);
      expect(await fromPage(allowedPage, '/pair/request', { method: 'POST' })).toBe('answered 200');
      expect(log.at(-1)).toMatchObject({ path: '/pair/request', origin: world.origin, status: 200 });
      await allowed.close();
    } finally {
      await browser.close();
    }
  });
});
