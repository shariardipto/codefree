// SPDX-License-Identifier: Apache-2.0
// The Docker server's web files (doc/09-hosting.md, self-host) and their security headers (doc/10-security.md).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webCsp, webHeadersFile } from '@codefree/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createNodeDeps } from '../src/node.js';
import { mountWeb, parseHeadersFile } from '../src/web.js';

const ORIGIN = 'http://localhost:8787';
const dirs: string[] = [];
const deps = createNodeDeps({
  dbPath: ':memory:',
  secret: 'test-secret-0123456789-0123456789-0123456789',
  baseURL: ORIGIN,
});
afterAll(() => {
  deps.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function webApp(headersFile?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'codefree-web-'));
  dirs.push(dir);
  // The website's landing page at `/`, and the app (app.html) for every other page (src/site.ts in apps/web).
  writeFileSync(join(dir, 'index.html'), '<!doctype html><h1>Landing</h1>');
  writeFileSync(join(dir, 'app.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dir, 'app.js'), 'export {};');
  if (headersFile !== undefined) writeFileSync(join(dir, '_headers'), headersFile);
  const app = createApp(() => deps);
  mountWeb(app, dir);
  return (path: string) => app.request(new Request(`${ORIGIN}${path}`));
}

describe('mountWeb', () => {
  it("sends the build's headers with pages, files and the single-page fallback, but not with the API", async () => {
    const policy = webCsp({ connectOrigins: ['https://api.x.ai'] });
    const get = webApp(webHeadersFile({ connectOrigins: ['https://api.x.ai'] }));
    for (const path of ['/', '/app.js', '/keys/deep/link']) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-security-policy'), path).toBe(policy);
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
    }
    expect(await (await get('/keys')).text()).toContain('id="root"');
    expect(await (await get('/')).text()).toContain('Landing');
    expect((await get('/_headers')).status).toBe(404);
    const api = await get('/api/v1/health');
    expect(api.headers.get('content-security-policy')).toBeNull();
  });

  it('falls back to the default policy for a build without _headers', async () => {
    const res = await webApp()('/');
    expect(res.headers.get('content-security-policy')).toBe(webCsp());
  });

  it('reads the _headers format the web build writes', () => {
    expect(parseHeadersFile('/*\n  content-security-policy: a; b\n  x-test: 1\n')).toEqual({
      'content-security-policy': 'a; b',
      'x-test': '1',
    });
  });
});
