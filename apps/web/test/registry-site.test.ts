// SPDX-License-Identifier: Apache-2.0
// The registry site (P4-04; Gate E1): a page for every provider, tool and MCP server, with probe results from the
// catalog; every link inside the site leads to a page; the Worker never runs for it; and in a browser, with the web
// CSP, the pages pass the accessibility checks and the filter works.
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { webSecurityHeaders } from '@codefree/shared';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildRegistrySite, type SiteInput } from '../src/registry-site.js';

const REPO = 'https://github.com/example/codefree';

const fixture: SiteInput = {
  repoUrl: REPO,
  providers: [
    {
      id: 'groq',
      name: 'Groq',
      protocol: 'openai-chat',
      base_url: 'https://api.groq.com/openai/v1',
      auth: { type: 'bearer', key_url: 'https://console.groq.com/keys' },
      free_tier: { rpm: 30, rpd: 14400, verified: '2026-11-01' },
      terms_url: 'https://groq.com/terms',
      data_policy: { trains_on_inputs: false, source: 'https://groq.com/privacy' },
    },
    {
      id: 'gone-ai',
      name: 'Gone <AI> & Co',
      protocol: 'openai-chat',
      base_url: 'https://api.gone.example/v1',
      auth: { type: 'bearer' },
    },
    {
      id: 'ollama',
      name: 'Ollama',
      protocol: 'openai-chat',
      base_url: 'http://127.0.0.1:11434/v1',
      local: true,
      auth: { type: 'none' },
    },
  ],
  tools: [
    {
      id: 'aider',
      name: 'Aider',
      protocol: 'openai-chat',
      config: { kind: 'yaml', path: '~/.aider.conf.yml', set: { 'openai-api-key': '{token}' } },
      launch: { command: 'aider', env: { OPENAI_API_KEY: '{token}' } },
    },
    {
      id: 'cline',
      name: 'Cline',
      protocol: 'openai-chat',
      config: { kind: 'manual', fields: { 'Base URL': '{base_url}', 'API key': '{token}' } },
    },
  ],
  mcp: [
    {
      id: 'brave-search',
      name: 'Brave Search',
      description: 'Searches the web.',
      homepage: 'https://github.com/brave/brave-search-mcp-server',
      license: 'MIT',
      command: 'npx',
      args: ['-y', '@brave/brave-search-mcp-server'],
      env: [{ name: 'BRAVE_API_KEY', description: 'Your key.', required: true, secret: true }],
    },
  ],
  catalog: {
    generated_at: '2026-12-01T03:00:00Z',
    providers: [
      {
        id: 'groq',
        probe: { ok: true, checked: '2026-12-01T03:00:00Z' },
        browser: { cors: true, verified: '2026-12-01' },
        models: [{ id: 'llama-3.3-70b' }, { id: 'qwen-coder' }],
      },
      {
        id: 'gone-ai',
        probe: {
          ok: false,
          checked: '2026-12-01T03:00:00Z',
          since: '2026-11-29T03:00:00Z',
          detail: 'HTTP 503',
        },
        models: [],
      },
    ],
  },
};

/** The page a site-internal link opens, or undefined for one that leads nowhere. */
function target(files: Map<string, string>, href: string): string | undefined {
  const [path, hash] = href.split('#') as [string, string | undefined];
  const file = `${decodeURIComponent(path).slice(1)}${path.endsWith('/') ? 'index.html' : ''}`;
  const page = files.get(file);
  if (page && hash && !page.includes(`id="${hash}"`)) return undefined;
  return page;
}

describe('the registry site, built', () => {
  const files = buildRegistrySite(fixture);
  const pages = [...files].filter(([path]) => path.endsWith('.html'));

  it('has an index and a page for every provider, tool and MCP server', () => {
    expect(pages.map(([path]) => path).sort()).toEqual(
      [
        'registry/index.html',
        'registry/providers/groq/index.html',
        'registry/providers/gone-ai/index.html',
        'registry/providers/ollama/index.html',
        'registry/tools/aider/index.html',
        'registry/tools/cline/index.html',
        'registry/mcp/brave-search/index.html',
      ].sort(),
    );
  });

  it('links only to its own pages, the app, and https addresses', () => {
    for (const [path, html] of pages) {
      for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const url = (href as string).replace(/&amp;/g, '&');
        if (url.startsWith('/registry/')) expect(target(files, url), `${path}: ${url}`).toBeDefined();
        else if (url.startsWith('/'))
          expect(['/', '/providers', '/favicon.svg'], `${path}: ${url}`).toContain(url);
        else if (!url.startsWith('#')) expect(url, path).toMatch(/^https:\/\//);
      }
    }
  });

  it('shows each provider’s probe result, and escapes what it shows', () => {
    const groq = files.get('registry/providers/groq/index.html') as string;
    expect(groq).toContain('The nightly probe reached it on 2026-12-01.');
    expect(groq).toContain('The web Playground can call it directly.');
    expect(groq).toContain('30 requests a minute, 14,400 requests a day');
    expect(groq).toContain('<code>codefree providers add groq</code>');
    expect(groq).toContain(`${REPO}/blob/main/registry/providers/groq.yaml`);
    expect(groq).toContain(`${REPO}/issues/new?template=broken-entry.yml&amp;entry=groq`);
    expect(files.get('registry/index.html')).toContain(`${REPO}/blob/main/registry/CONTRIBUTING.md`);
    const gone = files.get('registry/providers/gone-ai/index.html') as string;
    expect(gone).toContain('failed since 2026-11-29 (HTTP 503)');
    expect(gone).toContain('Gone &lt;AI&gt; &amp; Co');
    expect(gone).not.toContain('<AI>');
    expect(files.get('registry/providers/ollama/index.html')).toContain('Runs on your computer');
    expect(files.get('registry/index.html')).toContain('1 of 3 providers passed the nightly probe');
    expect(files.get('registry/mcp/brave-search/index.html')).toContain(
      'codefree mcp add brave-search --from brave-search --env BRAVE_API_KEY=…',
    );
    expect(files.get('registry/tools/cline/index.html')).toContain('writes nothing');
  });

  it('says the probe hasn’t run when no catalog is published yet', () => {
    const bare = buildRegistrySite({ ...fixture, catalog: null });
    expect(bare.get('registry/index.html')).toContain(
      'Probe results appear once the signed catalog is published.',
    );
    expect(bare.get('registry/providers/groq/index.html')).toContain('The nightly probe hasn&#39;t run yet.');
  });

  it('builds from the real registry: one page per manifest', () => {
    const read = (folder: string) => {
      const dir = new URL(`../../../registry/${folder}/`, import.meta.url);
      return readdirSync(dir)
        .filter((f) => f.endsWith('.yaml'))
        .map((f) => parse(readFileSync(new URL(f, dir), 'utf8')));
    };
    const input = {
      providers: read('providers'),
      tools: read('tools'),
      mcp: read('mcp'),
      catalog: null,
      repoUrl: REPO,
    };
    const site = buildRegistrySite(input);
    const count = input.providers.length + input.tools.length + input.mcp.length + 1;
    expect([...site.keys()].filter((p) => p.endsWith('.html'))).toHaveLength(count);
  });

  it('is served as static files: the Worker runs only for /api/*', () => {
    const text = readFileSync(new URL('../../../deploy/wrangler.jsonc', import.meta.url), 'utf8');
    const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as {
      assets: { directory: string; run_worker_first: string[] };
    };
    expect(config.assets.directory).toBe('../apps/web/dist');
    const glob = (pattern: string) =>
      new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    for (const path of ['/registry/', '/registry/providers/groq/', '/registry/filter.js'])
      for (const pattern of config.assets.run_worker_first)
        expect(glob(pattern).test(path), pattern).toBe(false);
  });
});

describe('the registry site, in a browser with the web CSP', () => {
  const files = buildRegistrySite(fixture);
  let server: Server;
  let base: string;
  let browser: Browser;
  const TYPES: Record<string, string> = { html: 'text/html', css: 'text/css', js: 'text/javascript' };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] as string;
      const body = files.get(`${path.slice(1)}${path.endsWith('/') ? 'index.html' : ''}`);
      if (!body) {
        res.writeHead(404).end();
        return;
      }
      const type =
        TYPES[(path.endsWith('/') ? 'index.html' : path).split('.').pop() as string] ?? 'text/plain';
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

  it('passes the accessibility checks, and the filter works under the CSP', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const blocked: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy|TrustedHTML|Trusted Type/i.test(message.text()))
        blocked.push(message.text());
    });
    for (const path of [
      '/registry/',
      '/registry/providers/groq/',
      '/registry/tools/aider/',
      '/registry/mcp/brave-search/',
    ]) {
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
    await page.goto(`${base}/registry/`);
    const filter = page.getByLabel('Filter the registry');
    await filter.waitFor(); // the script ran: the form is shown
    await filter.fill('brave');
    await expect.poll(() => page.locator('[data-search]:visible').count()).toBe(1);
    await expect.poll(() => page.getByRole('status').textContent()).toBe('1 of 6 shown');
    await filter.fill('');
    await expect.poll(() => page.locator('[data-search]:visible').count()).toBe(6);
    expect(blocked).toEqual([]);
    await context.close();
  });
});
