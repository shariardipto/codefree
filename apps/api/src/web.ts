// SPDX-License-Identifier: Apache-2.0
// The web app's files on the Docker server (doc/09-hosting.md, self-host), with the security headers of
// doc/10-security.md. REVIEW REQUIRED (CSP). The web build writes those headers to dist/_headers, which Cloudflare's
// static assets apply on the Worker; this server reads the same file, so both hosts send the same policy.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { webSecurityHeaders } from '@codefree/shared';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Hono } from 'hono';
import type { AppEnv } from './http.js';

/** Parses a `_headers` file as the web build writes it: one `/*` block of `  name: value` lines. */
export function parseHeadersFile(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+([A-Za-z0-9-]+):\s*(.+)$/.exec(line);
    if (match) headers[(match[1] as string).toLowerCase()] = (match[2] as string).trim();
  }
  return headers;
}

/** Serves `webDir` (a built apps/web) after the API routes, with the SPA fallback to index.html. */
export function mountWeb(app: Hono<AppEnv>, webDir: string): void {
  let headers = webSecurityHeaders();
  try {
    const fromBuild = parseHeadersFile(readFileSync(join(webDir, '_headers'), 'utf8'));
    if (fromBuild['content-security-policy']) headers = fromBuild;
  } catch {
    // An older build without _headers: the default policy (connect-src 'self').
  }
  app.use('*', async (c, next) => {
    await next();
    if (c.req.path.startsWith('/api/')) return;
    for (const [name, value] of Object.entries(headers)) c.res.headers.set(name, value);
  });
  app.get('/_headers', (c) => c.notFound()); // build metadata, not a page
  app.use('*', serveStatic({ root: webDir }));
  app.get('*', serveStatic({ root: webDir, path: 'index.html' }));
}
