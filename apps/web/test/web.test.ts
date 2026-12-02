// SPDX-License-Identifier: Apache-2.0
// The web shell in a real browser (Playwright): the landing page and the app under the production CSP, sign-in with
// nothing to set up after it (ADR-041: no vault, no unlock), the offline banner and sign-out, with no violations.
import { serverSchema } from '@codefree/db';
import { webCsp } from '@codefree/shared';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWebWorld, GITHUB_USER, routeGitHubAuthorize, signInWithGitHub } from './world.js';

const CSP = webCsp();

let world: Awaited<ReturnType<typeof createWebWorld>>;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];

beforeAll(async () => {
  world = await createWebWorld();
  context = await world.browser.newContext();
  await routeGitHubAuthorize(context);
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(
        `CSP violation: ${e.violatedDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber}:${e.columnNumber} ${e.sample}`,
      );
    });
  });
  page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
}, 180_000);

afterAll(async () => {
  await world?.close();
});

const heading = (name: string | RegExp) =>
  page.getByRole('heading', typeof name === 'string' ? { name, exact: true } : { name });

describe('the web shell', () => {
  it('serves every page with the CSP from apps/api', async () => {
    const res = await page.goto(world.origin);
    expect(res?.headers()['content-security-policy']).toBe(CSP);
    expect(res?.headers()['x-content-type-options']).toBe('nosniff');
    const deep = await page.request.get(`${world.origin}/some/deep/link`);
    expect(deep.headers()['content-security-policy']).toBe(CSP);
    expect(await deep.text()).toContain('<div id="root">');
    expect((await page.request.get(`${world.origin}/_headers`)).status()).toBe(404);
    // `/` is the website's landing page (src/site.ts); the app starts at /signin and /dashboard.
    await heading('Your AI keys, connected once.').waitFor();
    await page.goto(`${world.origin}/signin`);
    await heading('Sign in to Codefree').waitFor();
  });

  it('signs in with GitHub and lands on the dashboard, with nothing to set up first', async () => {
    await signInWithGitHub(page);
    await heading(`Welcome, ${GITHUB_USER.name}`).waitFor();
    expect(new URL(page.url()).pathname).toBe('/dashboard');
    const [user] = await world.deps.db.select().from(serverSchema.user);
    expect(user?.email).toBe(GITHUB_USER.email);
    // Reloading keeps you signed in: the session is all there is.
    await page.reload();
    await heading(`Welcome, ${GITHUB_USER.name}`).waitFor();
  });

  it('shows the offline banner while the browser is offline', async () => {
    // The page's fonts load lazily: let them arrive before the network goes away.
    await page.evaluate(() => document.fonts.ready);
    await context.setOffline(true);
    await page.getByTestId('offline-banner').getByText("You're offline.").waitFor();
    await context.setOffline(false);
    await page.getByTestId('offline-banner').waitFor({ state: 'detached' });
  });

  it('signs out and leaves nothing of the account in the browser', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await heading('Sign in to Codefree').waitFor();
    await page.reload();
    await heading('Sign in to Codefree').waitFor();
    const left = await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const open = indexedDB.open('codefree');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const names = [...db.objectStoreNames].filter((n) => n !== 'catalog_cache');
            if (names.length === 0) return resolve(0);
            const tx = db.transaction(names, 'readonly');
            let total = 0;
            for (const name of names) {
              const count = tx.objectStore(name).count();
              count.onsuccess = () => {
                total += count.result;
              };
            }
            tx.oncomplete = () => resolve(total);
          };
        }),
    );
    expect(left).toBe(0);
  });

  it('ran with no CSP violations or page errors', () => {
    expect(problems.filter((p) => !/Failed to load resource.*(401|404)/.test(p))).toEqual([]);
  });
});
