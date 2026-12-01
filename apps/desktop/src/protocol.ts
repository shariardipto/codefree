// SPDX-License-Identifier: Apache-2.0
// app://codefree: the built web UI, served by the main process from the app's own files (doc/07-clients.md,
// desktop). REVIEW REQUIRED (Electron security, CSP). Every response carries the web app's security headers, as
// the build wrote them to `_headers`, so the desktop sends the same CSP as the web. Paths can't leave the web
// folder. `/api/*` goes to the main process's API handler, `/gateway/*` to its chat proxy, and the catalog's address
// to the signed copy the CLI keeps (main.ts); the page checks that copy's signature itself.
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { parseHeadersFile, webSecurityHeaders } from '@codefree/shared';
import { APP_HOST } from './security.js';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.sig': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** The signed catalog's address, as on the website (doc/04-gateway.md, catalog). */
export const CATALOG_PATHS = new Set(['/catalog/v1/catalog.json', '/catalog/v1/catalog.json.sig']);

const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });

/** The headers the web build wrote, or the default policy for a build without them. */
export async function securityHeaders(webDir: string): Promise<Record<string, string>> {
  try {
    const fromBuild = parseHeadersFile(await readFile(join(webDir, '_headers'), 'utf8'));
    if (fromBuild['content-security-policy']) return fromBuild;
  } catch {
    // no _headers
  }
  return webSecurityHeaders();
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The app:// handler. `/`, and a path without an extension that isn't a file, is a page of the app (app.html: the
 * website's landing page is never shown here); a missing file with an extension is a 404, never HTML.
 */
export function appHandler(
  webDir: string,
  headers: Readonly<Record<string, string>>,
  api: (request: Request) => Promise<Response>,
  gateway: (request: Request) => Promise<Response> = async () => notFound(),
  catalog: (request: Request) => Promise<Response> = async () => notFound(),
): (request: Request) => Promise<Response> {
  const root = resolve(webDir);
  return async (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) return notFound();
    if (url.pathname.startsWith('/api/')) return api(request);
    if (url.pathname.startsWith('/gateway/')) return gateway(request);
    if (CATALOG_PATHS.has(url.pathname) && request.method === 'GET') return catalog(request);
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response('Method not allowed', { status: 405 });
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return notFound();
    }
    if (path.includes('\0') || path === '/_headers') return notFound();
    const file = resolve(root, `.${path}`);
    if (file !== root && !file.startsWith(root + sep)) return notFound();
    const shell = join(root, 'app.html');
    const target =
      path === '/' || path === '/index.html'
        ? shell
        : (await isFile(file))
          ? file
          : extname(path)
            ? null
            : shell;
    if (!target) return notFound();
    const body = request.method === 'HEAD' ? null : await readFile(target);
    return new Response(body, {
      headers: {
        ...headers,
        'content-type': TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
      },
    });
  };
}
