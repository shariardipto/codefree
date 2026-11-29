// SPDX-License-Identifier: Apache-2.0
// The web build. It also writes dist/_headers: the CSP and the other security headers (doc/10-security.md), which
// Cloudflare's static assets send on the Worker and the Docker server reads (apps/api/src/web.ts).
import { readFileSync } from 'node:fs';
import { webHeadersFile } from '@codefree/shared';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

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
  plugins: [react(), tailwindcss(), securityHeaders()],
  // Only the browser tests set this: a catalog key to trust instead of the built-in ones (src/lib/catalog.ts).
  define: { __CODEFREE_TEST_CATALOG_KEY__: JSON.stringify(process.env.CODEFREE_TEST_CATALOG_KEY ?? '') },
  build: {
    target: 'es2023',
    // No data: URLs for fonts or scripts: the CSP allows data: for images only.
    assetsInlineLimit: 0,
  },
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
});
