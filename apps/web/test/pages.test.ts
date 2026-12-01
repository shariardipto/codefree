// SPDX-License-Identifier: Apache-2.0
// The account pages in a real browser (Playwright), with an axe check on each: Providers, Keys, Profiles, Tools,
// Devices (with /device and /connect/vscode), Settings, Privacy and Terms. Items written here are read back as
// another client would, and an item another client writes shows up here.
import AxeBuilder from '@axe-core/playwright';
import { pkceChallenge } from '@codefree/auth';
import { importVaultKey, toBase64Url, unlockWithPassphrase, type VaultRecord } from '@codefree/crypto';
import { serverSchema } from '@codefree/db';
import { decryptItemData, encryptItemData, type ItemKeys } from '@codefree/sync';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createVaultIn,
  createWebWorld,
  GITHUB_USER,
  GROQ_KEY,
  routeGitHubAuthorize,
  signInWithGitHub,
} from './world.js';

const PASSPHRASE = 'harbor quartz velvet tundra 82';
const NEW_PASSPHRASE = 'saffron glacier anvil mosaic 19';

let world: Awaited<ReturnType<typeof createWebWorld>>;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];

beforeAll(async () => {
  world = await createWebWorld();
  context = await world.browser.newContext();
  await routeGitHubAuthorize(context);
  // The provider, as the browser would reach it: CORS allowed (the catalog says so), models listed.
  await context.route('https://api.groq.com/openai/v1/models', async (route) => {
    const ok = route.request().headers().authorization?.startsWith('Bearer gsk_');
    await route.fulfill({
      status: ok ? 200 : 401,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify(
        ok ? { data: [{ id: 'llama-3.3-70b' }, { id: 'qwen-coder' }] } : { error: { message: 'bad key' } },
      ),
    });
  });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(
        `CSP violation: ${e.violatedDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber} ${e.sample}`,
      );
    });
  });
  page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
}, 180_000);

afterAll(async () => {
  await world?.close();
});

const heading = (name: string | RegExp) =>
  page.getByRole('heading', typeof name === 'string' ? { name, exact: true } : { name });

/** No serious or critical accessibility problems (WCAG 2.2 AA rules). */
async function expectAccessible(label: string) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const bad = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(bad, label).toEqual([]);
}

const PATHS: Record<string, string> = {
  Providers: '/providers',
  Keys: '/keys',
  Profiles: '/profiles',
  Tools: '/tools',
  Devices: '/devices',
  Settings: '/settings',
};

/** In-app navigation, as a person clicks it; a page load from pages without the menu (/device, /connect). */
async function nav(link: string, title: string = link) {
  const menu = page.getByRole('navigation', { name: 'Main' });
  if ((await menu.count()) === 0) return go(PATHS[link] ?? '/dashboard', title);
  await menu.getByRole('link', { name: link, exact: true }).click();
  await heading(title).waitFor();
}

async function go(path: string, title: string | RegExp) {
  await page.goto(`${world.origin}${path}`);
  await heading(title).waitFor();
}

/** The vault key, as another client gets it: from the server's wraps and the passphrase. */
async function itemKeys(passphrase: string): Promise<ItemKeys> {
  const [user] = await world.deps.db.select().from(serverSchema.user);
  if (!user) throw new Error('no account');
  const record = (await page.evaluate(async () => (await fetch('/api/v1/vault')).json())) as VaultRecord;
  const raw = await unlockWithPassphrase(record, user.id, passphrase);
  return { key: await importVaultKey(raw), userId: user.id, keyVersion: record.key_version };
}

describe('the account pages', () => {
  it('shows Privacy and Terms without signing in', async () => {
    await go('/privacy', 'Privacy');
    await expectAccessible('privacy');
    await go('/terms', 'Terms');
    await expectAccessible('terms');
    await go('/signin', 'Sign in to Codefree');
    await expectAccessible('sign in');
  });

  it('signs in and sets up the vault', async () => {
    await signInWithGitHub(page);
    await heading('Create your vault').waitFor();
    await expectAccessible('vault setup');
    await createVaultIn(page, PASSPHRASE);
    await expectAccessible('home');
  });

  it('lists the signed catalog with filters, connects a provider and tests it from the browser', async () => {
    await nav('Providers');
    const catalog = page.getByRole('list', { name: 'Catalog' });
    await catalog.getByRole('heading', { name: 'Groq' }).waitFor();
    expect(await catalog.getByRole('listitem').count()).toBe(5);
    await page.getByLabel('Works in the browser').check();
    expect(await catalog.getByRole('listitem').count()).toBe(3);
    await page.getByLabel('Works in the browser').uncheck();
    await page.getByLabel('Search providers').fill('olla');
    await catalog.getByRole('heading', { name: 'Ollama (local)' }).waitFor();
    expect(await catalog.getByRole('listitem').count()).toBe(1);
    await page.getByLabel('Search providers').fill('');
    await expectAccessible('providers');

    await page.getByRole('button', { name: 'Connect Groq' }).click();
    await page.getByLabel('API key').fill(GROQ_KEY);
    expect(await page.getByLabel('Models').inputValue()).toBe('llama-3.3-70b\nqwen-coder');
    await page.getByRole('button', { name: 'Save connection' }).click();
    const mine = page.getByRole('list', { name: 'Your connections' });
    await mine.getByText('2 models · key …mnop').waitFor();
    await mine.getByRole('button', { name: 'Test' }).click();
    await mine.getByText('Works: 2 models.').waitFor();

    // Gemini doesn't allow calls from a web page: its key is saved here and tested through the CLI (Gate B1.1).
    await page.getByRole('button', { name: 'Connect Google Gemini' }).click();
    await page.getByLabel('API key').fill('gemini-test-key-wxyz');
    await page.getByLabel('Models').fill('gemini-flash');
    await page.getByRole('button', { name: 'Save connection' }).click();
    const gemini = mine.getByRole('listitem').filter({ hasText: 'Google Gemini' });
    await gemini.getByText('1 model · key …wxyz').waitFor();
    await gemini.getByText('codefree providers test').waitFor();
  });

  it('replaces a key, shown only as a hint', async () => {
    await nav('Keys');
    const keys = page.getByRole('list', { name: 'Your keys' });
    await keys.getByText('…mnop').waitFor();
    await expectAccessible('keys');
    await keys
      .getByRole('listitem')
      .filter({ hasText: '…mnop' })
      .getByRole('button', { name: 'Replace' })
      .click();
    await page.getByLabel('New key for Groq').fill('gsk_rotated_key_zzzz9876');
    await page.getByRole('button', { name: 'Save key' }).click();
    await keys.getByText('…9876').waitFor();
    expect(await page.content()).not.toContain('gsk_rotated_key');
  });

  it('builds an ordered profile', async () => {
    await nav('Profiles');
    await page.getByRole('button', { name: 'New profile' }).click();
    await page.getByLabel('Profile name').fill('coding');
    for (const model of ['Groq · qwen-coder', 'Groq · llama-3.3-70b']) {
      await page.getByLabel('Add a model').selectOption({ label: model });
      await page.getByRole('button', { name: 'Add', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Move Groq · llama-3.3-70b up' }).click();
    await expectAccessible('profile editor');
    await page.getByRole('button', { name: 'Save profile' }).click();
    await page
      .getByRole('list', { name: 'Your profiles' })
      .getByText('pinned · llama-3.3-70b → qwen-coder')
      .waitFor();
  });

  it('syncs what it wrote as ciphertext, and shows what another client wrote', async () => {
    const keys = await itemKeys(PASSPHRASE);
    // The outbox pushes after a short pause.
    await expect
      .poll(
        async () =>
          (await world.deps.db.select().from(serverSchema.syncItem)).filter((r) => !r.deleted).length,
        {
          timeout: 15_000,
        },
      )
      .toBe(5);
    const rows = (await world.deps.db.select().from(serverSchema.syncItem)).filter((r) => r.ciphertext);
    for (const r of rows)
      expect(Buffer.from(r.ciphertext as Uint8Array).toString('latin1')).not.toContain('gsk_');
    const opened = await Promise.all(
      rows.map((r) => decryptItemData(keys, r.itemId, toBase64Url(r.ciphertext as Uint8Array))),
    );
    expect(opened.find((i) => i.kind === 'profile')?.data).toMatchObject({
      name: 'coding',
      mode: 'pinned',
      models: [{ model: 'llama-3.3-70b' }, { model: 'qwen-coder' }],
    });
    const secrets = opened
      .filter((i) => i.kind === 'credential')
      .map((i) => (i.data as { secret: string }).secret);
    expect(secrets.sort()).toEqual(['gemini-test-key-wxyz', 'gsk_rotated_key_zzzz9876']);

    // A connection made elsewhere (the CLI uses the same format) arrives on the next pull.
    const itemId = crypto.randomUUID();
    const ciphertext = await encryptItemData(keys, itemId, 'connection', {
      provider: 'anthropic',
      label: 'Anthropic from the CLI',
      models: [{ id: 'claude-x', context_window: 200_000, tools: true }],
    });
    const status = await page.evaluate(
      async (item) =>
        (
          await fetch('/api/v1/sync/push', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ items: [item] }),
          })
        ).status,
      { item_id: itemId, updated_at: Date.now(), deleted: false, ciphertext },
    );
    expect(status).toBe(200);
    await page.reload(); // the next load pulls it
    await nav('Providers');
    await page.getByRole('list', { name: 'Your connections' }).getByText('Anthropic from the CLI').waitFor();
  });

  it('approves a CLI sign-in code and revokes the device', async () => {
    const start = await world.app.request(
      new Request(`${world.origin}/api/auth/device/code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-codefree-client-ip': '127.0.0.9' },
        body: JSON.stringify({ client_id: 'codefree-cli' }),
      }),
    );
    const code = (await start.json()) as { device_code: string; user_code: string };
    await go(`/device?user_code=${code.user_code}`, 'Approve a CLI sign-in');
    await expectAccessible('device approve');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Approve' }).click();
    await heading('CLI signed in').waitFor();
    const token = await world.app.request(
      new Request(`${world.origin}/api/auth/device/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: code.device_code,
          client_id: 'codefree-cli',
        }),
      }),
    );
    expect(((await token.json()) as { access_token?: string }).access_token).toBeTruthy();

    await nav('Devices');
    const list = page.getByRole('list', { name: 'Signed-in devices' });
    await list.getByText('(this browser)').waitFor();
    expect(await list.getByRole('listitem').count()).toBe(2);
    await expectAccessible('devices');
    await list.getByRole('button', { name: /^Revoke / }).click();
    await expect.poll(() => list.getByRole('listitem').count()).toBe(1);
  });

  it('connects an editor with PKCE', async () => {
    const state = 'editor-state-0123456789';
    const verifier = 'v'.repeat(20) + crypto.randomUUID().replace(/-/g, '');
    await go(
      `/connect/vscode?state=${state}&challenge=${await pkceChallenge(verifier)}`,
      'Connect an editor',
    );
    await expectAccessible('connect editor');
    await page.getByRole('button', { name: 'Connect the editor' }).click();
    const code = ((await page.getByLabel('Connect code').textContent()) ?? '').trim();
    expect(await page.getByRole('link', { name: 'Open the editor' }).getAttribute('href')).toBe(
      `vscode://codefree.codefree/connect?code=${code}&state=${state}`,
    );
    const exchange = await world.app.request(
      new Request(`${world.origin}/api/v1/connect/exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, state, verifier }),
      }),
    );
    expect(((await exchange.json()) as { token?: string }).token).toBeTruthy();
  });

  it('opens the Ctrl+K palette to jump to a page', async () => {
    await nav('Tools', 'Set up your tools'); // the palette lives in the signed-in frame
    await page.keyboard.press('Control+K');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.waitFor();
    await expectAccessible('palette');
    await page.keyboard.type('prof');
    expect(await palette.getByRole('option').allTextContents()).toEqual(['ProfilesPage']);
    await page.keyboard.press('Enter');
    await heading('Profiles').waitFor();
    expect(await palette.isVisible()).toBe(false);
  });

  it('shows the tool setup commands', async () => {
    await nav('Tools', 'Set up your tools');
    await page.getByText('codefree setup claude-code').waitFor();
    await page.getByText(/install\.sh \| sh$/).waitFor();
    await expectAccessible('setup');
  });

  it('changes the passphrase, makes a new recovery key, and switches the theme', async () => {
    await nav('Settings');
    await page.getByText('Signs in with: github').waitFor();
    await expectAccessible('settings');
    await page.getByLabel('Current passphrase').fill(PASSPHRASE);
    await page.getByLabel('New passphrase', { exact: true }).fill(NEW_PASSPHRASE);
    await page.getByLabel('Confirm new passphrase').fill(NEW_PASSPHRASE);
    await page.getByRole('button', { name: 'Change passphrase' }).click();
    await page.getByText('Passphrase changed.').waitFor();

    await page.getByLabel('Passphrase', { exact: true }).fill(NEW_PASSPHRASE);
    await page.getByRole('button', { name: 'Make a new recovery key' }).click();
    const recovery = (await page.getByLabel('New recovery key').textContent()) ?? '';
    expect(recovery).toMatch(/^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
    await page.getByRole('button', { name: "I've saved it" }).click();

    await page.getByLabel('Theme').selectOption('dark');
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
    await expectAccessible('settings, dark');

    // Unlocking returns to the page you were on.
    await page.getByRole('button', { name: 'Lock now' }).click();
    await heading('Unlock your vault').waitFor();
    await page.getByLabel('Passphrase').fill(NEW_PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await heading('Settings').waitFor();
    await page.getByRole('button', { name: 'Lock', exact: true }).click();
    await heading('Unlock your vault').waitFor();
    await page.getByRole('button', { name: 'Use the recovery key instead' }).click();
    await page.getByLabel('Recovery key').fill(recovery);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await heading('Settings').waitFor();
  });

  it('rotates the vault key: every item re-encrypted, a new recovery key, the old key useless', async () => {
    await nav('Settings');
    const before = await itemKeys(NEW_PASSPHRASE);
    await page.getByLabel('Passphrase for rotation').fill(NEW_PASSPHRASE);
    await page.getByRole('button', { name: 'Rotate vault key' }).click();
    const recovery = (await page.getByLabel('Recovery key after rotation').textContent()) ?? '';
    expect(recovery).toMatch(/^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
    await page.getByRole('button', { name: "I've saved the new recovery key" }).click();

    const after = await itemKeys(NEW_PASSPHRASE);
    expect(after.keyVersion).toBe(before.keyVersion + 1);
    // Once the outbox is pushed, every item on the server opens with the new key and none with the old one.
    const opens = async (keys: ItemKeys) => {
      const rows = (await world.deps.db.select().from(serverSchema.syncItem)).filter((r) => r.ciphertext);
      const results = await Promise.all(
        rows.map((r) =>
          decryptItemData(keys, r.itemId, toBase64Url(r.ciphertext as Uint8Array)).then(
            () => true,
            () => false,
          ),
        ),
      );
      return { total: rows.length, open: results.filter(Boolean).length };
    };
    await expect
      .poll(async () => (await opens(after)).open, { timeout: 15_000 })
      .toBe((await opens(after)).total);
    expect((await opens(before)).open).toBe(0);

    // This browser carries on with the new key, and the new recovery key unlocks it.
    await nav('Keys');
    await page.getByRole('list', { name: 'Your keys' }).getByText('…9876').waitFor();
    await page.getByRole('button', { name: 'Lock', exact: true }).click();
    await heading('Unlock your vault').waitFor();
    await page.getByRole('button', { name: 'Use the recovery key instead' }).click();
    await page.getByLabel('Recovery key').fill(recovery);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await heading('Keys').waitFor();
  });

  it('deletes the account', async () => {
    await nav('Settings');
    const remove = page.getByRole('button', { name: 'Delete my account' });
    expect(await remove.isDisabled()).toBe(true);
    await page.getByLabel(`Type ${GITHUB_USER.email} to confirm`).fill(GITHUB_USER.email);
    await remove.click();
    await heading('Sign in to Codefree').waitFor();
    expect(await world.deps.db.select().from(serverSchema.user)).toEqual([]);
  });

  it('ran with no CSP violations or page errors', () => {
    expect(problems.filter((p) => !/Failed to load resource.*(401|404)/.test(p))).toEqual([]);
  });
});
