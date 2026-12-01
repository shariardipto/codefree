// SPDX-License-Identifier: Apache-2.0
// The web shell in a real browser (Playwright): sign-in, vault setup, unlock and lock, sync into IndexedDB, the
// offline banner and sign-out, all under the production CSP with no violations.
import { serverSchema } from '@codefree/db';
import { webCsp } from '@codefree/shared';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWebWorld, GITHUB_USER } from './world.js';

const PASSPHRASE = 'orbit lantern cobalt meadow 47';
// The world's catalog marks one provider browser-enabled, so the build lets the page reach it.
const CSP = webCsp({
  connectOrigins: ['https://api.anthropic.com', 'https://api.groq.com', 'https://api.openai.com'],
});

let world: Awaited<ReturnType<typeof createWebWorld>>;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];

beforeAll(async () => {
  world = await createWebWorld();
  context = await world.browser.newContext();
  // Stand-in for github.com/login/oauth/authorize: the user approves, GitHub sends them back with a code.
  await context.route('https://github.com/login/oauth/authorize**', async (route) => {
    const url = new URL(route.request().url());
    const back = new URL(url.searchParams.get('redirect_uri') ?? '');
    back.searchParams.set('code', 'gh-test-code');
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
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
const vaultRows = () => world.deps.db.select().from(serverSchema.vaultKey);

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

  it('signs in with GitHub and lands on vault setup', async () => {
    await page.getByRole('button', { name: 'Continue with GitHub' }).click();
    await heading('Create your vault').waitFor();
    const [user] = await world.deps.db.select().from(serverSchema.user);
    expect(user?.email).toBe(GITHUB_USER.email);
  });

  it('creates the vault only after the recovery key is saved', async () => {
    const passphrase = page.getByLabel('Passphrase', { exact: true });
    const create = page.getByRole('button', { name: 'Create vault' });

    await passphrase.fill('short');
    await page.getByText('Use at least 12 characters').waitFor();
    await passphrase.fill('password1234');
    await page.getByLabel('Confirm passphrase').fill('password1234');
    await page
      .getByText(/Very weak|Weak|Fair/)
      .first()
      .waitFor();
    expect(await create.isDisabled()).toBe(true);

    await passphrase.fill(PASSPHRASE);
    await page.getByLabel('Confirm passphrase').fill(`${PASSPHRASE}x`);
    await page.getByText("The passphrases don't match.").waitFor();
    await page.getByLabel('Confirm passphrase').fill(PASSPHRASE);
    await page.getByText('Strong enough.').waitFor();
    await create.click();

    await heading('Save your recovery key').waitFor();
    const recoveryKey = (await page.getByLabel('Recovery key').textContent()) ?? '';
    expect(recoveryKey).toMatch(/^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
    expect(await vaultRows()).toHaveLength(0); // nothing uploaded yet
    const finish = page.getByRole('button', { name: "I've saved it: finish" });
    expect(await finish.isDisabled()).toBe(true);
    await page.getByLabel('Or type its last group').fill((recoveryKey.split('-').at(-1) ?? '').toLowerCase());
    await finish.click();

    await heading(/^Welcome/).waitFor();
    const [vault] = await vaultRows();
    expect(vault?.keyVersion).toBe(1);
    const stored = JSON.stringify(vault);
    expect(stored).not.toContain(PASSPHRASE);
    expect(stored).not.toContain(recoveryKey);
    (globalThis as { recoveryKey?: string }).recoveryKey = recoveryKey;
  });

  it('stays unlocked across a reload, and pulls synced items into IndexedDB', async () => {
    // Another device's change, as it would arrive: ciphertext the server can't read.
    const pushed = await page.evaluate(async () => {
      const res = await fetch('/api/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          items: [
            {
              item_id: crypto.randomUUID(),
              updated_at: Date.now(),
              deleted: false,
              ciphertext: 'AQ'.repeat(40),
            },
          ],
        }),
      });
      return res.status;
    });
    expect(pushed).toBe(200);
    await page.reload();
    await heading(/^Welcome/).waitFor();
    // It arrived in IndexedDB; this vault key can't open it, and the page says so.
    await page.getByText('1 synced items use another vault key.').waitFor();
  });

  it('shows the offline banner while the browser is offline', async () => {
    await context.setOffline(true);
    await page.getByTestId('sync-banner').getByText("You're offline.").waitFor();
    await context.setOffline(false);
    await page.getByTestId('sync-banner').waitFor({ state: 'detached' });
  });

  it('locks, refuses a wrong passphrase, and unlocks with the passphrase or the recovery key', async () => {
    await page.getByRole('button', { name: 'Lock' }).click();
    await heading('Unlock your vault').waitFor();
    await page.reload();
    await heading('Unlock your vault').waitFor(); // the key is gone, not just hidden

    await page.getByLabel('Passphrase').fill('not my passphrase at all');
    await page.getByRole('button', { name: 'Unlock' }).click();
    await page.getByText('Wrong passphrase.').waitFor();
    await page.getByLabel('Passphrase').fill(PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await heading(/^Welcome/).waitFor();

    await page.getByRole('button', { name: 'Lock' }).click();
    await page.getByRole('button', { name: 'Use the recovery key instead' }).click();
    await page.getByLabel('Recovery key').fill((globalThis as { recoveryKey?: string }).recoveryKey ?? '');
    await page.getByRole('button', { name: 'Unlock' }).click();
    await heading(/^Welcome/).waitFor();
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
            const tx = db.transaction(['meta', 'sync_record'], 'readonly');
            let total = 0;
            for (const name of ['meta', 'sync_record']) {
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
