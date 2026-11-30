// SPDX-License-Identifier: Apache-2.0
// A world for the web app's browser tests: the real API in-process (SQLite) serving a fresh build of the web app
// through mountWeb (the Docker server's code, with its CSP), and GitHub's OAuth endpoints answered here, so
// sign-in runs end to end without calling GitHub.
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createNodeDeps, mountWeb } from '@codefree/api';
import { withClientIp } from '@codefree/auth';
import { buildCatalog, generateSigningKey, serializeCatalog, signCatalog } from '@codefree/catalog';
import { serve } from '@hono/node-server';
import { type Browser, chromium, type Page } from 'playwright';
import { build } from 'vite';

const webRoot = fileURLToPath(new URL('..', import.meta.url));

export const GITHUB_USER = { id: 4242, login: 'ada', name: 'Ada Lovelace', email: 'ada@example.com' };

/** GitHub's token and user endpoints, as Better Auth calls them from the server. */
function answerGitHub(realFetch: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === 'https://github.com' && url.pathname === '/login/oauth/access_token')
      return Response.json({
        access_token: 'gh-test-access',
        token_type: 'bearer',
        scope: 'read:user,user:email',
      });
    if (url.origin === 'https://api.github.com' && url.pathname === '/user')
      return Response.json({ ...GITHUB_USER, avatar_url: 'https://avatars.example/ada.png' });
    if (url.origin === 'https://api.github.com' && url.pathname === '/user/emails')
      return Response.json([
        { email: GITHUB_USER.email, primary: true, verified: true, visibility: 'public' },
      ]);
    return realFetch(input, init);
  };
}

export const GROQ_KEY = 'gsk_test_key_abcdefghijklmnop';

/** A small catalog, signed with a key only this test build trusts: three browser-enabled providers (one per
 * protocol) and a local server. */
async function testCatalog() {
  const key = await generateSigningKey();
  const body = serializeCatalog(
    buildCatalog({
      manifests: [
        {
          id: 'groq',
          name: 'Groq',
          protocol: 'openai-chat',
          base_url: 'https://api.groq.com/openai/v1',
          auth: { type: 'bearer', key_url: 'https://console.groq.com/keys' },
          discovery: { type: 'openai-models' },
          models_source: 'models.dev',
          browser: { cors: true, verified: '2026-11-29' },
          status: 'unverified',
        },
        {
          id: 'anthropic',
          name: 'Anthropic',
          protocol: 'anthropic-messages',
          base_url: 'https://api.anthropic.com/v1',
          auth: { type: 'header', name: 'x-api-key' },
          discovery: { type: 'anthropic-models' },
          browser: {
            cors: true,
            extra_headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
            verified: '2026-11-29',
          },
          status: 'unverified',
        },
        {
          id: 'openai',
          name: 'OpenAI',
          protocol: 'openai-responses',
          base_url: 'https://api.openai.com/v1',
          auth: { type: 'bearer' },
          discovery: { type: 'openai-models' },
          browser: { cors: true, verified: '2026-11-29' },
          status: 'unverified',
        },
        {
          id: 'ollama',
          name: 'Ollama (local)',
          protocol: 'openai-chat',
          base_url: 'http://localhost:11434/v1',
          local: true,
          auth: { type: 'none' },
          discovery: { type: 'openai-models' },
          status: 'unverified',
        },
        {
          id: 'google-gemini',
          name: 'Google Gemini',
          protocol: 'openai-chat',
          base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
          auth: { type: 'bearer' },
          discovery: { type: 'openai-models' },
          browser: { cors: false, verified: '2026-11-29' },
          status: 'unverified',
        },
      ],
      modelsDev: {
        groq: {
          models: {
            'qwen-coder': {
              tool_call: true,
              limit: { context: 131072, output: 8192 },
              cost: { input: 0.29, output: 0.59 },
            },
            'llama-3.3-70b': {
              tool_call: true,
              limit: { context: 131072, output: 8192 },
              cost: { input: 0.59, output: 0.79 },
            },
          },
        },
      },
      generatedAt: '2026-11-29T03:00:00.000Z',
    }),
  );
  return { publicKey: key.publicKey, body, sig: await signCatalog(body, key.privateKey) };
}

export async function createWebWorld() {
  const webDir = mkdtempSync(join(tmpdir(), 'codefree-web-'));
  const catalog = await testCatalog();
  const catalogDir = mkdtempSync(join(tmpdir(), 'codefree-catalog-')); // outside the build's output, which is emptied
  const catalogFile = join(catalogDir, 'catalog.json');
  writeFileSync(catalogFile, catalog.body);
  process.env.CODEFREE_CATALOG = catalogFile; // connect-src gets the browser-enabled provider
  process.env.CODEFREE_TEST_CATALOG_KEY = catalog.publicKey;
  await build({
    root: webRoot,
    configFile: join(webRoot, 'vite.config.ts'),
    configLoader: 'runner',
    logLevel: 'warn',
    build: { outDir: webDir, emptyOutDir: true },
  });
  delete process.env.CODEFREE_CATALOG;
  delete process.env.CODEFREE_TEST_CATALOG_KEY;
  // Served as the static asset, as the deploy ships it.
  mkdirSync(join(webDir, 'catalog/v1'), { recursive: true });
  writeFileSync(join(webDir, 'catalog/v1/catalog.json'), catalog.body);
  writeFileSync(join(webDir, 'catalog/v1/catalog.json.sig'), catalog.sig);

  const realFetch = globalThis.fetch;
  globalThis.fetch = answerGitHub(realFetch);

  let handler: (request: Request) => Response | Promise<Response> = () =>
    new Response('starting', { status: 503 });
  const server = serve({
    fetch: (request: Request) => handler(withClientIp(request, '127.0.0.1')),
    port: 0,
    hostname: '127.0.0.1',
  });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const deps = createNodeDeps({
    dbPath: ':memory:',
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: origin,
    github: { clientId: 'gh-test', clientSecret: 'gh-test-secret' },
  });
  const app = createApp(() => deps);
  mountWeb(app, webDir);
  handler = (request) => app.fetch(request);

  const channel = process.env.CODEFREE_BROWSER_CHANNEL;
  const browser: Browser = await chromium.launch(channel ? { channel } : {});

  return {
    origin,
    deps,
    app,
    webDir,
    browser,
    async close() {
      await browser.close();
      server.close();
      deps.close();
      globalThis.fetch = realFetch;
      rmSync(webDir, { recursive: true, force: true });
      rmSync(catalogDir, { recursive: true, force: true });
    },
  };
}

/** Signs in with GitHub (the stand-in authorize page must be routed on the context). */
export async function signInWithGitHub(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Continue with GitHub' }).click();
}

/** Routes github.com's authorize page back to the app with a code, as GitHub would after the user approves. */
export async function routeGitHubAuthorize(context: import('playwright').BrowserContext): Promise<void> {
  await context.route('https://github.com/login/oauth/authorize**', async (route) => {
    const url = new URL(route.request().url());
    const back = new URL(url.searchParams.get('redirect_uri') ?? '');
    back.searchParams.set('code', 'gh-test-code');
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
}

/** Vault setup with the type-back confirmation. Returns the recovery key. */
export async function createVaultIn(page: Page, passphrase: string): Promise<string> {
  await page.getByLabel('Passphrase', { exact: true }).fill(passphrase);
  await page.getByLabel('Confirm passphrase').fill(passphrase);
  await page.getByText('Strong enough.').waitFor();
  await page.getByRole('button', { name: 'Create vault' }).click();
  const recoveryKey = (await page.getByLabel('Recovery key').textContent()) ?? '';
  await page.getByLabel('Or type its last group').fill(recoveryKey.split('-').at(-1) ?? '');
  await page.getByRole('button', { name: "I've saved it: finish" }).click();
  await page.getByRole('heading', { name: /^Welcome/ }).waitFor();
  return recoveryKey;
}
