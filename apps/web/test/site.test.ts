// SPDX-License-Identifier: Apache-2.0
// The website's public pages (P5-08; ADR-040; Gate F3): a landing page, downloads and a setup page per client, as
// static files the Worker never runs for; links that lead somewhere; no AI on the website; and in a browser with the
// web CSP, the accessibility checks pass.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { webSecurityHeaders } from '@codefree/shared';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_ROUTES, buildSite } from '../src/site.js';

const REPO = 'https://github.com/example/codefree';
const files = buildSite({ repoUrl: REPO });
const pages = [...files].filter(([path]) => path.endsWith('.html'));
const glob = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

describe('the website, built', () => {
  it('has the landing page, downloads, and a setup page per client', () => {
    expect(pages.map(([path]) => path).sort()).toEqual(
      [
        'index.html',
        'download/index.html',
        'setup/index.html',
        ...['desktop', 'cli', 'vscode', 'agents', 'mcp', 'editors'].map((c) => `setup/${c}/index.html`),
      ].sort(),
    );
    const landing = files.get('index.html') as string;
    for (const step of ['Sign in', 'Pick a provider', 'Paste your key', 'Pick a model', 'Use it'])
      expect(landing).toContain(`<strong>${step}</strong>`);
    expect(landing).toContain('href="/signin"');
    expect(landing).toContain('href="/signin?new=1"');
  });

  it('links to its own pages, the app, the registry, and https addresses only', () => {
    const app = new Set(APP_ROUTES.map((r) => `/${r}`));
    for (const [path, html] of pages)
      for (const [, raw] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const href = (raw as string).replace(/&amp;/g, '&');
        const [bare = ''] = href.split(/[?#]/);
        if (href.startsWith('#')) continue;
        if (!href.startsWith('/')) expect(href, path).toMatch(/^https:\/\//);
        else if (bare.startsWith('/registry/') || bare === '/favicon.svg') continue;
        else if (bare.endsWith('/'))
          expect(files.has(`${bare.slice(1)}index.html`), `${path}: ${href}`).toBe(true);
        else if (bare === '/site.css') expect(files.has('site.css')).toBe(true);
        else expect(app.has(bare), `${path}: ${href}`).toBe(true);
      }
  });

  it('is static: the Worker runs only for /api/*, and the app is a file at each of its routes', () => {
    const text = readFileSync(new URL('../../../deploy/wrangler.jsonc', import.meta.url), 'utf8');
    const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as {
      assets: { run_worker_first: string[] };
    };
    for (const path of ['/', '/download/', '/setup/cli/', '/signin', '/dashboard', '/providers'])
      for (const pattern of config.assets.run_worker_first)
        expect(glob(pattern).test(path), path).toBe(false);
    // Every route of the app (src/app/router.tsx) is copied, so a reload is a file too.
    const router = readFileSync(new URL('../src/app/router.tsx', import.meta.url), 'utf8');
    for (const route of APP_ROUTES) expect(router, route).toContain(`path: '/${route}'`);
  });

  it('runs no AI: no chat or Playground on the website (ADR-040)', () => {
    for (const [path, html] of pages) expect(html.toLowerCase(), path).not.toMatch(/playground|\/chat\b/);
    expect(APP_ROUTES).not.toContain('playground');
    // The app registers its chat only inside the desktop app.
    const router = readFileSync(new URL('../src/app/router.tsx', import.meta.url), 'utf8');
    expect(router).toMatch(/desktopBridge\(\) \? \[playgroundRoute\] : \[\]/);
  });
});

describe('the website, in a browser with the web CSP', () => {
  let server: Server;
  let base: string;
  let browser: Browser;
  const TYPES: Record<string, string> = { html: 'text/html', css: 'text/css' };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] as string;
      const name = `${path.slice(1)}${path.endsWith('/') ? 'index.html' : ''}`;
      const body = files.get(name);
      if (!body) {
        res.writeHead(404).end();
        return;
      }
      const type = TYPES[name.split('.').pop() as string] ?? 'text/plain';
      res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, ...webSecurityHeaders() }).end(body);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const channel = process.env.CODEFREE_BROWSER_CHANNEL;
    browser = await chromium.launch(channel ? { channel } : {});
  });
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('passes the accessibility checks on every kind of page', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const blocked: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy|Trusted Type/i.test(message.text())) blocked.push(message.text());
    });
    for (const path of ['/', '/download/', '/setup/', '/setup/cli/', '/setup/agents/']) {
      await page.goto(`${base}${path}`);
      await page.getByRole('heading', { level: 1 }).waitFor();
      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id),
        path,
      ).toEqual([]);
    }
    expect(blocked).toEqual([]);
    await context.close();
  });
});
