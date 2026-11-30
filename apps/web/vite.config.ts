// SPDX-License-Identifier: Apache-2.0
// The web build. It also writes dist/_headers: the CSP and the other security headers (doc/10-security.md), which
// Cloudflare's static assets send on the Worker and the Docker server reads (apps/api/src/web.ts); and the registry
// site in dist/registry/ (src/registry-site.ts), static files the Worker never runs for.
import { readdirSync, readFileSync } from 'node:fs';
import { REPO_URL, webHeadersFile } from '@codefree/shared';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { parse } from 'yaml';
import { buildRegistrySite, type SiteCatalog, type SiteInput } from './src/registry-site.js';

/**
 * Provider origins the Playground may call, from the catalog the deploy ships (CODEFREE_CATALOG, a
 * catalog.json whose signature the deploy already checked): those with `browser.cors: true`.
 */
function connectOrigins(): string[] {
  const file = process.env.CODEFREE_CATALOG;
  if (!file) return [];
  const catalog = JSON.parse(readFileSync(file, 'utf8')) as {
    providers?: Array<{ base_url?: string; browser?: { cors?: boolean } }>;
  };
  return (catalog.providers ?? [])
    .filter((p) => p.browser?.cors === true && p.base_url && !p.base_url.includes('{'))
    .map((p) => new URL(p.base_url as string).origin);
}

/** The manifests in one registry folder, as parsed. */
function manifests<T>(folder: string): T[] {
  const dir = new URL(`../../registry/${folder}/`, import.meta.url);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => parse(readFileSync(new URL(f, dir), 'utf8')) as T);
}

/** The registry site, from registry/ and the catalog the deploy ships (none yet: the pages say the probe hasn't run). */
function registrySite(): Plugin {
  return {
    name: 'codefree-registry-site',
    apply: 'build',
    generateBundle() {
      const file = process.env.CODEFREE_CATALOG;
      const input: SiteInput = {
        providers: manifests('providers'),
        tools: manifests('tools'),
        mcp: manifests('mcp'),
        catalog: file ? (JSON.parse(readFileSync(file, 'utf8')) as SiteCatalog) : null,
        repoUrl: REPO_URL,
      };
      for (const [fileName, source] of buildRegistrySite(input))
        this.emitFile({ type: 'asset', fileName, source });
    },
  };
}

function securityHeaders(): Plugin {
  return {
    name: 'codefree-security-headers',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: '_headers',
        source: webHeadersFile({ connectOrigins: connectOrigins() }),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), securityHeaders(), registrySite()],
  // Only the browser tests set this: a catalog key to trust instead of the built-in ones (src/lib/catalog.ts).
  define: { __CODEFREE_TEST_CATALOG_KEY__: JSON.stringify(process.env.CODEFREE_TEST_CATALOG_KEY ?? '') },
  build: {
    target: 'es2023',
    // No data: URLs for fonts or scripts: the CSP allows data: for images only.
    assetsInlineLimit: 0,
  },
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
});
