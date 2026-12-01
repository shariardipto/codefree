// SPDX-License-Identifier: Apache-2.0
// The desktop app's parts that run without Electron: the app:// file server, the security helpers and the sidecar.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ALLOWED_PERMISSIONS,
  appHandler,
  appSettings,
  cliVersion,
  externalUrl,
  findCli,
  gatewayPort,
  gatewayRunning,
  isAppUrl,
  runCli,
  securityHeaders,
  statsLines,
  trayMenu,
  webPreferences,
} from '../src/index.js';

const FAKE_CLI = fileURLToPath(new URL('./support/fake-cli.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'codefree-desktop-'));
const web = join(root, 'web');
mkdirSync(join(web, 'assets'), { recursive: true });
// The website's landing page, and the app (app.html), which is all the desktop app ever shows.
writeFileSync(join(web, 'index.html'), '<!doctype html><title>Landing</title>');
writeFileSync(join(web, 'app.html'), '<!doctype html><title>Codefree</title>');
writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1)');
writeFileSync(join(web, 'assets', 'module.wasm'), new Uint8Array([0, 97, 115, 109]));
writeFileSync(
  join(web, '_headers'),
  "/*\n  content-security-policy: default-src 'self'\n  x-content-type-options: nosniff\n",
);
writeFileSync(join(root, 'secret.txt'), 'outside the web folder');
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('app:// file server', () => {
  const api: string[] = [];
  const handler = appHandler(web, { 'content-security-policy': "default-src 'self'" }, async (request) => {
    api.push(new URL(request.url).pathname);
    return Response.json({}, { status: 401 });
  });
  const get = (path: string, method = 'GET') => handler(new Request(`app://codefree${path}`, { method }));

  it('serves the built files with their types and the security headers', async () => {
    const page = await get('/');
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toBe("default-src 'self'");
    expect(await page.text()).toContain('<title>Codefree</title>');
    expect((await get('/assets/app.js')).headers.get('content-type')).toMatch(/^text\/javascript/);
    expect((await get('/assets/module.wasm')).headers.get('content-type')).toBe('application/wasm');
  });

  it("answers the app's pages with app.html, never the landing page, and a missing file with 404", async () => {
    expect(await (await get('/dashboard')).text()).toContain('<title>Codefree</title>');
    expect(await (await get('/index.html')).text()).toContain('<title>Codefree</title>');
    expect((await get('/assets/missing.js')).status).toBe(404);
  });

  it('answers the catalog’s address with the copy it is given, and nothing else there', async () => {
    const asked: string[] = [];
    const withCatalog = appHandler(
      web,
      {},
      async () => Response.json({}, { status: 401 }),
      undefined,
      async (request) => {
        asked.push(new URL(request.url).pathname);
        return new Response('signed', { headers: { 'content-type': 'application/json' } });
      },
    );
    const at = (path: string, method = 'GET') =>
      withCatalog(new Request(`app://codefree${path}`, { method }));
    expect(await (await at('/catalog/v1/catalog.json')).text()).toBe('signed');
    expect(await (await at('/catalog/v1/catalog.json.sig')).text()).toBe('signed');
    expect(asked).toEqual(['/catalog/v1/catalog.json', '/catalog/v1/catalog.json.sig']);
    expect((await at('/catalog/v1/other.json')).status).toBe(404);
    expect((await at('/catalog/v1/catalog.json', 'POST')).status).toBe(405);
    // Without a catalog handler, the address is a 404 (the page then offers the built-in providers).
    expect((await get('/catalog/v1/catalog.json')).status).toBe(404);
  });

  it('keeps every path inside the web folder', async () => {
    for (const path of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/..%2fsecret.txt',
      '/..%5csecret.txt',
      '/_headers',
    ])
      expect((await get(path)).status, path).toBe(404);
    expect((await handler(new Request('app://elsewhere/'))).status).toBe(404);
    expect((await get('/', 'POST')).status).toBe(405);
  });

  it('sends /api/* to the API handler', async () => {
    expect((await get('/api/v1/bootstrap?since=0')).status).toBe(401);
    expect(api).toEqual(['/api/v1/bootstrap']);
  });

  it("reads the build's _headers, and falls back to the default policy", async () => {
    expect(await securityHeaders(web)).toEqual({
      'content-security-policy': "default-src 'self'",
      'x-content-type-options': 'nosniff',
    });
    expect((await securityHeaders(join(root, 'none')))['content-security-policy']).toContain(
      "default-src 'self'",
    );
  });
});

describe('security settings', () => {
  it('isolates and sandboxes the renderer, with no Node', () => {
    expect(webPreferences('/app/preload.cjs')).toMatchObject({
      preload: '/app/preload.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    });
    expect([...ALLOWED_PERMISSIONS]).toEqual(['clipboard-sanitized-write']);
  });

  it('knows its own pages, and opens only https links outside', () => {
    expect(isAppUrl('app://codefree/chat')).toBe(true);
    for (const url of ['app://other/', 'https://codefree.example/', 'file:///C:/', '', null, 'not a url'])
      expect(isAppUrl(url)).toBe(false);
    expect(externalUrl('https://example.com/docs')).toBe('https://example.com/docs');
    for (const url of [
      'http://example.com/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://u:p@example.com/',
    ])
      expect(externalUrl(url)).toBeNull();
  });
});

describe('the settings for development and tests', () => {
  it('are ignored once the app is installed', () => {
    const env = {
      CODEFREE_DESKTOP_CLI: '["node","other-cli.mjs"]',
      CODEFREE_DESKTOP_USER_DATA: join(root, 'other-profile'),
      CODEFREE_HOME: join(root, 'home'),
    };
    expect(appSettings(env, false)).toEqual(env);
    expect(appSettings(env, true)).toEqual({ CODEFREE_HOME: join(root, 'home') });
  });
});

describe('the CLI sidecar', () => {
  it('runs the CLI from the override, the app, or PATH', () => {
    expect(findCli({ CODEFREE_DESKTOP_CLI: '["node","cli.mjs"]' }, undefined, 'linux')).toEqual({
      command: 'node',
      args: ['cli.mjs'],
    });
    expect(() => findCli({ CODEFREE_DESKTOP_CLI: '"codefree"' }, undefined, 'linux')).toThrow(/JSON array/);
    const resources = join(root, 'resources');
    mkdirSync(join(resources, 'bin'), { recursive: true });
    writeFileSync(join(resources, 'bin', 'codefree.exe'), '');
    expect(findCli({}, resources, 'win32')).toEqual({
      command: join(resources, 'bin', 'codefree.exe'),
      args: [],
    });
    expect(findCli({}, resources, 'linux')).toEqual({ command: 'codefree', args: [] });
  });

  it('asks the CLI its version, without a shell, and copes when it is missing', async () => {
    const cli = { command: process.execPath, args: [FAKE_CLI] };
    expect(await cliVersion(cli)).toBe('9.9.9-test');
    expect((await runCli(cli, ['nope'])).code).toBe(2);
    expect(await cliVersion({ command: join(root, 'no-such-cli'), args: [] })).toBeNull();
  });
});

describe('the tray', () => {
  const noop = { start() {}, stop() {}, open() {}, chat() {}, copyKey() {}, newKey() {}, quit() {} };
  const labels = (state: Parameters<typeof trayMenu>[0]) =>
    trayMenu(state, noop).map((item) => item.label ?? item.type);

  it("shows the gateway's state and the one action that fits it", () => {
    expect(labels({ running: false, port: 4141, busy: false })).toEqual([
      'Gateway: stopped',
      'Start the gateway',
      'separator',
      'Copy the API key for apps',
      'New API key for apps',
      'separator',
      'Open Codefree',
      'Open the chat',
      'separator',
      'Quit Codefree',
    ]);
    expect(labels({ running: true, port: 5151, busy: false }).slice(0, 2)).toEqual([
      'Gateway: running on port 5151',
      'Stop the gateway',
    ]);
    const busy = trayMenu({ running: false, port: 4141, busy: true }, noop);
    expect(busy[0]?.label).toBe('Gateway: working…');
    expect(busy[1]?.enabled).toBe(false);
  });

  it("shows today's numbers once signed in, and offers the API key for apps only then", () => {
    const stats = {
      requests: 1234,
      failures: 2,
      input_tokens: 50_000,
      output_tokens: 7000,
      success_rate: 0.998,
      last_model: 'groq/openai/gpt-oss-120b',
    };
    const menu = trayMenu({ running: true, port: 4141, busy: false, stats }, noop);
    expect(menu.map((m) => m.label).filter(Boolean)).toEqual(
      expect.arrayContaining([
        'Today: 1,234 requests, 57,000 tokens',
        'Success rate: 100%',
        'Last model: groq/openai/gpt-oss-120b',
      ]),
    );
    expect(menu.find((m) => m.label === 'Copy the API key for apps')?.enabled).toBe(true);
    const signedOut = trayMenu({ running: false, port: 4141, busy: false }, noop);
    expect(signedOut.find((m) => m.label === 'Copy the API key for apps')?.enabled).toBe(false);
    expect(statsLines({ ...stats, success_rate: null, last_model: null })).toEqual([
      'Today: 1,234 requests, 57,000 tokens',
    ]);
  });

  it("finds the gateway's port as the CLI does", () => {
    expect(gatewayPort({})).toBe(4141);
    expect(gatewayPort({ CODEFREE_GATEWAY_PORT: '5151' })).toBe(5151);
    expect(gatewayPort({ CODEFREE_GATEWAY_PORT: 'nope' })).toBe(4141);
  });

  it("counts only the gateway's own answer as running", async () => {
    const answering = (res: Response) => (async () => res) as unknown as typeof fetch;
    const refused = (async () => {
      throw new TypeError('connection refused');
    }) as unknown as typeof fetch;
    const unauthorized = Response.json(
      { error: { message: 'Send the local admin token.', type: 'authentication_error' } },
      { status: 401 },
    );
    expect(await gatewayRunning(4141, answering(unauthorized))).toBe(true);
    expect(await gatewayRunning(4141, refused)).toBe(false);
    expect(await gatewayRunning(4141, answering(new Response('<html>', { status: 401 })))).toBe(false);
    expect(await gatewayRunning(4141, answering(new Response('nope', { status: 404 })))).toBe(false);
  });
});
