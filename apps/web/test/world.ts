// SPDX-License-Identifier: Apache-2.0
// A world for the web app's browser tests: the real API in-process (SQLite) serving a fresh build of the web app
// through mountWeb (the Docker server's code, with its CSP), and GitHub's OAuth endpoints answered here, so
// sign-in runs end to end without calling GitHub.
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createNodeDeps, mountWeb } from '@codefree/api';
import { withClientIp } from '@codefree/auth';
import { serve } from '@hono/node-server';
import { type Browser, chromium } from 'playwright';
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

export async function createWebWorld() {
  const webDir = mkdtempSync(join(tmpdir(), 'codefree-web-'));
  await build({
    root: webRoot,
    configFile: join(webRoot, 'vite.config.ts'),
    configLoader: 'runner',
    logLevel: 'warn',
    build: { outDir: webDir, emptyOutDir: true },
  });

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
    webDir,
    browser,
    async close() {
      await browser.close();
      server.close();
      deps.close();
      globalThis.fetch = realFetch;
      rmSync(webDir, { recursive: true, force: true });
    },
  };
}
