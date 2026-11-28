// SPDX-License-Identifier: Apache-2.0
// The P0-11 sign-in check page (doc/11 Gate A5). The web shell replaces it in P1-12.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const built = (file: string) => readFileSync(`${root}dist/${file}`, 'utf8');

describe('sign-in check page', () => {
  beforeAll(() => {
    execFileSync(process.execPath, ['scripts/build-spike.mjs'], { cwd: root, stdio: 'ignore' });
  });

  it('builds into dist/, which the Worker and the Docker image serve', () => {
    expect(built('index.html')).toContain('<script type="module" src="/spike.js"></script>');
    expect(built('spike.js').length).toBeGreaterThan(0);
    expect(built('spike.css').length).toBeGreaterThan(0);
  });

  it('has no inline script, style or handler, so a strict CSP can serve it (doc/10)', () => {
    const html = built('index.html');
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
    for (const [, url] of html.matchAll(/\s(?:src|href)="([^"]*)"/g)) expect(url).toMatch(/^\/[^/]/);
  });

  it('calls only same-origin auth and account paths, and never writes HTML', () => {
    const js = built('spike.js');
    const calls = [...js.matchAll(/fetch\('([^']*)'/g)].map(([, url]) => url).sort();
    expect(calls).toEqual(['/api/auth/sign-in/social', '/api/auth/sign-out', '/api/v1/me']);
    expect(js).not.toMatch(/https?:\/\/|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
  });
});
