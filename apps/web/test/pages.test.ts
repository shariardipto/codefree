// SPDX-License-Identifier: Apache-2.0
// The dashboard in a real browser (Playwright), with an axe check on each page (P5-09; ADR-040 to ADR-043): sign in
// with nothing else to set up, connect a provider with a key the page never gets back, pick a model, see usage, and
// the account pages (Devices with /device and /connect/vscode, Tools, Settings, Privacy and Terms). No chat on the
// website.
import AxeBuilder from '@axe-core/playwright';
import { pkceChallenge } from '@codefree/auth';
import { freeListOf, parseCatalog } from '@codefree/catalog';
import { serverSchema } from '@codefree/db';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWebWorld, GITHUB_USER, GROQ_KEY, routeGitHubAuthorize, signInWithGitHub } from './world.js';

const NEW_KEY = 'gsk_replaced_key_000009876';

let world: Awaited<ReturnType<typeof createWebWorld>>;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];
/** Every API answer the page got, to check none carries a key. */
const answers: string[] = [];

beforeAll(async () => {
  world = await createWebWorld();
  // These tests walk every page several times a minute, past the per-user burst limit, which the API's own suites
  // test: here it's lifted.
  world.deps.rateLimiter = { hit: async () => ({ allowed: true, remaining: 1, retryAfterSeconds: 0 }) };
  context = await world.browser.newContext();
  await routeGitHubAuthorize(context);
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
  page.on('response', async (res) => {
    if (new URL(res.url()).pathname.startsWith('/api/')) answers.push(await res.text().catch(() => ''));
  });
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
  Dashboard: '/dashboard',
  Providers: '/providers',
  Models: '/models',
  Usage: '/usage',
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

const settingsRow = async () => {
  const [user] = await world.deps.db.select().from(serverSchema.user);
  const rows = await world.deps.db.select().from(serverSchema.userSettings);
  return rows.find((r) => r.userId === user?.id);
};

describe('the dashboard', () => {
  it('shows Privacy and Terms without signing in', async () => {
    await go('/privacy', 'Privacy');
    await expectAccessible('privacy');
    await go('/terms', 'Terms');
    await expectAccessible('terms');
    await go('/signin', 'Sign in to Codefree');
    await expectAccessible('sign in');
  });

  it('signs in with nothing else to set up', async () => {
    await signInWithGitHub(page);
    await heading(`Welcome, ${GITHUB_USER.name}`).waitFor();
    await expectAccessible('dashboard');
  });

  it('connects a provider with a key the page never gets back', async () => {
    await nav('Providers');
    await page.getByLabel('Search providers').fill('groq');
    await page
      .getByRole('listitem')
      .filter({ hasText: 'Groq' })
      .getByRole('button', { name: 'Connect' })
      .click();
    await heading('Connect Groq').waitFor();
    await expectAccessible('connect');
    await page.getByLabel('API key').fill(GROQ_KEY);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByText(`Key …${GROQ_KEY.slice(-4)}`).waitFor();
    await expectAccessible('providers');
    // The server holds the key sealed (ADR-041); the page never received it.
    const keys = await world.deps.db.select().from(serverSchema.providerKey);
    expect(keys).toHaveLength(1);
    expect(JSON.stringify(keys)).not.toContain(GROQ_KEY);
    expect(answers.join('\n')).not.toContain(GROQ_KEY);
  });

  it('replaces a key, shown only as a hint, and turns a provider off and on', async () => {
    await page.getByRole('button', { name: 'Replace key' }).click();
    await page.getByLabel('API key for Groq').fill(NEW_KEY);
    await page.getByRole('button', { name: 'Save key' }).click();
    await page.getByText('Key …9876').waitFor();
    await page.getByRole('button', { name: 'Turn off' }).click();
    await page.getByText('Turned off').waitFor();
    await page.getByRole('button', { name: 'Turn on' }).click();
    await page.getByRole('button', { name: 'Turn off' }).waitFor();
    expect(answers.join('\n')).not.toContain(NEW_KEY);
  });

  it('checks every key, shows its health, sets monthly caps and imports more keys (ADR-046, ADR-047)', async () => {
    // The server's free list and a provider that lists its models, as on a real deploy.
    const served = parseCatalog(await (await fetch(`${world.origin}/catalog/v1/catalog.json`)).text());
    if (!served) throw new Error('no catalog');
    world.deps.freeList = async () => freeListOf(served);
    world.deps.fetch = (async () =>
      Response.json({ data: [{ id: 'qwen-coder' }, { id: 'llama-3.3-70b' }] })) as typeof fetch;
    await nav('Providers');
    await page.getByRole('button', { name: 'Check all' }).click();
    await page.getByTestId('key-health').getByText('Healthy').first().waitFor();
    await page.getByText('1 free models listed', { exact: false }).first().waitFor();

    await page.getByRole('button', { name: 'Monthly caps' }).first().click();
    await page.getByLabel('Requests a month for Groq').fill('500');
    await page.getByRole('button', { name: 'Save caps' }).click();
    await page.getByText('Caps: 500 requests', { exact: false }).waitFor();
    await expectAccessible('providers, keys');

    await page.getByLabel('Keys to import').fill('GROQ_API_KEY=gsk_imported_key_00000001');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByText('Imported 1 key.').waitFor();
    await expect
      .poll(
        async () =>
          (JSON.parse((await settingsRow())?.document ?? '{}') as { connections: unknown[] }).connections
            .length,
      )
      .toBe(2);
    expect(answers.join(' ')).not.toContain('gsk_imported_key_00000001');
    // Back to one Groq key for the steps after this one.
    await page.getByRole('button', { name: 'Disconnect' }).last().click();
    await expect
      .poll(
        async () =>
          (JSON.parse((await settingsRow())?.document ?? '{}') as { connections: unknown[] }).connections
            .length,
      )
      .toBe(1);
    world.deps.freeList = undefined;
    world.deps.fetch = undefined;
  });

  it('picks a model, which becomes the default profile', async () => {
    await nav('Models');
    await expectAccessible('models');
    // Only free models show, each marked by how it stays free, with the free plan's billing note (ADR-045).
    const free = page.getByRole('region', { name: 'Groq: free models' });
    await free.getByText('llama-3.1-8b-free').waitFor();
    await free.getByText('Keep billing off on this account to stay free.').waitFor();
    await free.getByRole('listitem').filter({ hasText: 'qwen-coder' }).getByText('Free plan').waitFor();
    expect(await page.getByText('llama-3.3-70b').count()).toBe(0); // paid: hidden
    await free
      .getByRole('listitem')
      .filter({ hasText: 'qwen-coder' })
      .getByRole('button', { name: 'Use' })
      .click();
    await page.getByText('In use: qwen-coder, as codefree/coding.').waitFor();
    const doc = JSON.parse((await settingsRow())?.document ?? '{}') as {
      profiles: Array<{ name: string; models: Array<{ model: string }> }>;
      preferences: Record<string, unknown>;
    };
    expect(doc.profiles).toEqual([
      expect.objectContaining({ name: 'coding', models: [expect.objectContaining({ model: 'qwen-coder' })] }),
    ]);
    expect(doc.preferences).toEqual({ default_profile: 'coding' });
    await nav('Dashboard', `Welcome, ${GITHUB_USER.name}`);
    await page.getByText('Model in use: qwen-coder (codefree/coding)').waitFor();
  });

  it('switches between Auto and Manual, and orders and turns off models in Manual (ADR-048)', async () => {
    await nav('Models');
    const mode = page.getByRole('group', { name: 'Model mode' });
    await mode.getByRole('button', { name: 'Manual' }).click();
    const order = page.getByRole('list', { name: 'Manual order' });
    await order.getByRole('listitem').first().waitFor();
    const before = await order.getByRole('switch').count();
    expect(before).toBeGreaterThan(1);
    await order.getByRole('switch').first().click();
    await page
      .getByRole('button', { name: /^Move .* down$/ })
      .first()
      .click();
    await expectAccessible('models, manual');
    let doc = JSON.parse((await settingsRow())?.document ?? '{}') as {
      routing?: { mode: string; manual: Array<{ on: boolean }> };
      profiles: Array<{ name: string }>;
    };
    await expect
      .poll(async () => {
        doc = JSON.parse((await settingsRow())?.document ?? '{}');
        return doc.routing?.manual.filter((e) => !e.on).length;
      })
      .toBe(1);
    expect(doc.routing?.mode).toBe('manual');
    expect(doc.profiles.some((p) => p.name === 'coding')).toBe(false); // the mode now picks for codefree/coding
    await mode.getByRole('button', { name: 'Auto' }).click();
    await expect
      .poll(async () => (JSON.parse((await settingsRow())?.document ?? '{}') as typeof doc).routing?.mode)
      .toBe('auto');
  });

  it('lists every free model with its availability and health, sets the strategy, shows the budget and a model page', async () => {
    const served = parseCatalog(await (await fetch(`${world.origin}/catalog/v1/catalog.json`)).text());
    if (!served) throw new Error('no catalog');
    world.deps.freeList = async () => freeListOf(served);
    world.deps.fetch = (async () => Response.json({ data: [{ id: 'qwen-coder' }] })) as typeof fetch;
    try {
      await nav('Models');
      const table = page.getByRole('region', { name: 'Free models' });
      await page.getByRole('button', { name: "Refresh Groq's models" }).click();
      await table.getByRole('row').filter({ hasText: 'qwen-coder' }).getByText('Available').waitFor();
      await table.getByRole('row').filter({ hasText: 'llama-3.1-8b-free' }).getByText('Not listed').waitFor();
      await table.getByRole('row').filter({ hasText: 'qwen-coder' }).getByText('untested').waitFor();
      expect(await table.getByRole('row').filter({ hasText: 'llama-3.3-70b' }).count()).toBe(0); // paid: hidden

      await page.getByLabel('Auto ranks within each size class by').selectOption('speed');
      await expect
        .poll(
          async () =>
            (JSON.parse((await settingsRow())?.document ?? '{}') as { routing?: { strategy?: string } })
              .routing?.strategy,
        )
        .toBe('speed');
      await page
        .getByRole('region', { name: "This month's free tokens" })
        .getByText('tokens a month', { exact: false })
        .waitFor();
      await expectAccessible('models table');

      await table.getByRole('link', { name: 'qwen-coder' }).click();
      await heading('qwen-coder').waitFor();
      await page.getByText('Free: Free plan').waitFor();
      await page.getByText('Available: available', { exact: false }).waitFor();
      await expectAccessible('model page');
    } finally {
      world.deps.freeList = undefined;
      world.deps.fetch = undefined;
    }
  });

  it('creates, reorders and renames a fallback chain', async () => {
    await nav('Profiles');
    await page.getByLabel('Name', { exact: true }).fill('chain');
    await page.getByLabel('Models').fill('qwen-coder llama-3.1-8b-free');
    await page.getByRole('button', { name: 'Save profile' }).click();
    const order = page.getByRole('list', { name: 'Order of codefree/chain' });
    await order.getByRole('listitem').first().waitFor();
    await page.getByRole('button', { name: 'Move qwen-coder down in chain' }).click();
    await expect
      .poll(async () => order.getByRole('listitem').first().textContent())
      .toContain('llama-3.1-8b-free');
    await page.getByLabel('New name for chain').fill('chain-two');
    await page.getByRole('button', { name: 'Rename' }).click();
    await page.getByText('codefree/chain-two').waitFor();
    const doc = JSON.parse((await settingsRow())?.document ?? '{}') as {
      profiles: Array<{ name: string; models: Array<{ model: string }> }>;
    };
    expect(doc.profiles.find((x) => x.name === 'chain-two')?.models.map((m) => m.model)).toEqual([
      'llama-3.1-8b-free',
      'qwen-coder',
    ]);
  });

  it('shows usage: what devices uploaded, and what a provider says is left', async () => {
    const [user] = await world.deps.db.select().from(serverSchema.user);
    const today = new Date().toISOString().slice(0, 10);
    await world.deps.db.insert(serverSchema.usageMonth).values({
      userId: user?.id ?? '',
      month: today.slice(0, 7),
      data: JSON.stringify({
        days: { [today.slice(8, 10)]: { 'device-1': [['groq', 'qwen-coder', 1200, 300, 3]] } },
        balances: { openrouter: [4.5, 'usd', `${today}T08:00:00Z`] },
      }),
      version: 1,
      updatedAt: Date.now(),
    });
    // The Models page read the usage before these totals existed: a fresh load reads them again.
    await page.reload();
    await nav('Usage');
    await page.getByText('3 requests, 100% succeeded, 1,200 tokens in and 300 out.').waitFor();
    await page.getByText('openrouter: 4.5 USD left').waitFor();
    // By provider, with tokens per day; this computer's own analytics are the desktop app's.
    await page
      .getByRole('table', { name: /Each provider's requests/ })
      .getByText('groq')
      .waitFor();
    await page.getByRole('img', { name: 'Tokens per day' }).waitFor();
    expect(await page.getByText('This computer').count()).toBe(0);
    await expectAccessible('usage');
  });

  it('builds a profile', async () => {
    await nav('Profiles');
    await page.getByLabel('Name', { exact: true }).fill('fast');
    await page.getByLabel('Models').fill('llama-3.3-70b, qwen-coder');
    await page.getByRole('button', { name: 'Save profile' }).click();
    await page.getByText('codefree/fast').waitFor();
    await expectAccessible('profiles');
  });

  it('has no chat on the website (ADR-040)', async () => {
    expect(
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Chat' }).count(),
    ).toBe(0);
    await page.goto(`${world.origin}/chat`);
    await page.getByRole('navigation', { name: 'Main' }).waitFor();
    expect(await heading('Chat').count()).toBe(0);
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

  it('passes the accessibility checks on every page in dark mode too', async () => {
    const dark = await world.browser.newContext({
      colorScheme: 'dark',
      storageState: await context.storageState(),
    });
    const view = await dark.newPage();
    try {
      // One page load, then in-app navigation, as a person moves around (a load per page would pass the burst limit).
      await view.goto(`${world.origin}/dashboard`);
      for (const [name, path] of Object.entries(PATHS)) {
        await view.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
        await view.waitForURL(`**${path}`);
        await view.getByRole('heading', { level: 1 }).first().waitFor();
        const result = await new AxeBuilder({ page: view })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        const bad = result.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
        expect(bad, `${name} (dark)`).toEqual([]);
      }
    } finally {
      await dark.close();
    }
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
    // The Agents panel is the desktop app's: the website shows the commands.
    expect(await page.getByRole('list', { name: 'Agents' }).count()).toBe(0);
    await expectAccessible('setup');
    // Each tool has its own setup page: the command, dry run and undo, and what setup writes or prints.
    await page.getByRole('link', { name: 'How to set up Codex' }).click();
    await heading('Set up Codex').waitFor();
    await page.getByText('codefree setup codex --undo').waitFor();
    await page.getByText('~/.codex/config.toml').waitFor();
    await expectAccessible('tool');
    await page.goto(`${world.origin}/tool?id=cursor`);
    await heading('Set up Cursor').waitFor();
    await page.getByRole('list', { name: 'Values to paste' }).getByText('{base_url}').waitFor();
  });

  it('switches the theme', async () => {
    await nav('Settings');
    await page.getByText('Signs in with: github').waitFor();
    await expectAccessible('settings');
    await page.getByLabel('Theme').selectOption('dark');
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
    await expectAccessible('settings, dark');
  });

  it('offers the built-in providers while no signed catalog is published, and takes the model when connecting', async () => {
    // As on a deploy with no catalog yet: its address answers with a page, and nothing is cached in this browser.
    await context.route('**/catalog/v1/catalog.json*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>Codefree</title>',
      }),
    );
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const request = indexedDB.deleteDatabase('codefree');
          request.onsuccess = request.onerror = () => resolve(null);
        }),
    );
    await go('/providers', 'Providers');
    await page.getByText("The model lists aren't available yet").waitFor();
    await page.getByLabel('Search providers').fill('mistral');
    await page
      .getByRole('listitem')
      .filter({ has: page.getByText('Mistral AI', { exact: true }) })
      .getByRole('button', { name: 'Connect' })
      .click();
    await heading('Connect Mistral AI').waitFor();
    await expectAccessible('connect without a catalog');
    await page.getByLabel('API key').fill('mistral-test-key-0123456789');
    // With no model list, a model must be named, or nothing could use the connection.
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page
      .getByText("Name the model to use: Mistral AI's model list isn't available here yet.")
      .waitFor();
    await page.getByLabel('Models').fill('mistral-small-latest');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByText('Key …6789').waitFor();
    // Without the catalog nothing is known to be free, so no model shows (ADR-045).
    await nav('Models');
    await page.getByText("The catalog that says which models are free isn't available yet").waitFor();
    // The catalog is published meanwhile: the next page asks again, and the built-in list gives way to it.
    await context.unroute('**/catalog/v1/catalog.json*');
    await nav('Providers');
    await page.getByText("The model lists aren't available yet").waitFor({ state: 'detached' });
    await page.getByLabel('Search providers').fill('groq');
    await page
      .getByRole('listitem')
      .filter({ hasText: 'Groq' })
      .getByRole('button', { name: 'Connect', exact: true })
      .click();
    await heading('Connect Groq').waitFor();
    // Its models come from the catalog: there's no model field to fill in.
    expect(await page.getByLabel('Models').count()).toBe(0);
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  it('deletes the account, and its settings and keys with it', async () => {
    await nav('Settings');
    const remove = page.getByRole('button', { name: 'Delete my account' });
    expect(await remove.isDisabled()).toBe(true);
    await page.getByLabel(`Type ${GITHUB_USER.email} to confirm`).fill(GITHUB_USER.email);
    await remove.click();
    await heading('Sign in to Codefree').waitFor();
    expect(await world.deps.db.select().from(serverSchema.user)).toEqual([]);
    expect(await world.deps.db.select().from(serverSchema.providerKey)).toEqual([]);
    expect(await world.deps.db.select().from(serverSchema.userSettings)).toEqual([]);
  });

  it('ran with no CSP violations or page errors', () => {
    expect(problems.filter((p) => !/Failed to load resource.*(401|404)/.test(p))).toEqual([]);
  });
});

describe('the design system gallery (ADR-052)', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    it(`renders every component accessibly in ${colorScheme} mode, with fonts and styles from this origin only`, async () => {
      const gallery = await world.browser.newContext({ colorScheme });
      const hosts = new Set<string>();
      const view = await gallery.newPage();
      view.on('request', (r) => hosts.add(new URL(r.url()).host));
      await view.goto(`${world.origin}/gallery`);
      await view.getByRole('heading', { name: 'Design system' }).waitFor();
      await view.evaluate(() => document.fonts.ready);
      expect(await view.evaluate(() => document.fonts.check('14px Inter'))).toBe(true);
      expect([...hosts]).toEqual([new URL(world.origin).host]);

      // Keyboard: tabs follow the arrow keys, the palette opens with Ctrl+K and closes with Escape.
      await view.getByRole('tab', { name: 'Models' }).focus();
      await view.keyboard.press('ArrowRight');
      await view.getByRole('tab', { name: 'Keys', selected: true }).waitFor();
      await view.getByText('No keys yet').waitFor();
      await view.keyboard.press('ArrowLeft');
      await view.getByRole('columnheader', { name: 'Success' }).getByRole('button').click();
      expect(await view.getByRole('columnheader', { name: 'Success' }).getAttribute('aria-sort')).toBe(
        'ascending',
      );
      await view.keyboard.press('Control+k');
      await view.getByRole('combobox', { name: 'Search commands' }).waitFor();
      await view.keyboard.press('Escape');
      await view.getByRole('combobox', { name: 'Search commands' }).waitFor({ state: 'hidden' });

      const result = await new AxeBuilder({ page: view })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const bad = result.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
      expect(bad, `gallery ${colorScheme}`).toEqual([]);
      await gallery.close();
    });
  }
});
