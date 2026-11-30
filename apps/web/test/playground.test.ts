// SPDX-License-Identifier: Apache-2.0
// The Playground in a real browser (Playwright; Gate B check 3): answers stream from three providers, one per
// protocol, replayed from the recorded fixtures in packages/canonical. Plus Stop, copy as code, history, and the
// "use it through the CLI" path, and images for a model with image input. The page calls the providers directly;
// nothing goes through Codefree.
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { importVaultKey, unlockWithPassphrase, type VaultRecord } from '@codefree/crypto';
import { serverSchema } from '@codefree/db';
import { type ConnectionData, encryptItemData, type ItemKeys, keyHint } from '@codefree/sync';
import type { BrowserContext, Page, Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createVaultIn, createWebWorld, routeGitHubAuthorize, signInWithGitHub } from './world.js';

const PASSPHRASE = 'lagoon cipher maple orbit 64';
const fixture = (name: string) =>
  readFileSync(
    new URL(`../../../packages/canonical/test/fixtures/stream.${name}.sse`, import.meta.url),
    'utf8',
  );
const ANSWER = 'Paris is sunny at 21°C.';

/** A 1×1 PNG. */
const DOT =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const KEYS = { groq: 'gsk_groq_test_1111', anthropic: 'sk-ant-test-2222', openai: 'sk-openai-test-3333' };

let world: Awaited<ReturnType<typeof createWebWorld>>;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];
const seen: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
let releaseSlow: (() => void) | undefined;

/** A provider's streaming endpoint, as the browser reaches it (CORS allowed, as the catalog says). */
async function provider(route: Route, sse: string, keyHeader: string, key: string) {
  const request = route.request();
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*, authorization',
    'access-control-allow-methods': 'POST, OPTIONS',
  };
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  const headers = await request.allHeaders();
  const body = request.postDataJSON() as { model?: string };
  seen.push({ url: request.url(), headers, body });
  if (body.model === 'slow') {
    await new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    return route.abort().catch(() => {});
  }
  const ok =
    keyHeader === 'authorization' ? headers.authorization === `Bearer ${key}` : headers[keyHeader] === key;
  if (!ok) return route.fulfill({ status: 401, headers: cors, body: '{"error":{"message":"bad key"}}' });
  return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sse });
}

beforeAll(async () => {
  world = await createWebWorld();
  context = await world.browser.newContext();
  await routeGitHubAuthorize(context);
  await context.route('https://api.groq.com/openai/v1/chat/completions', (r) =>
    provider(r, fixture('openai-chat'), 'authorization', KEYS.groq),
  );
  await context.route('https://api.anthropic.com/v1/messages', (r) =>
    provider(r, fixture('anthropic-messages'), 'x-api-key', KEYS.anthropic),
  );
  await context.route('https://api.openai.com/v1/responses', (r) =>
    provider(r, fixture('openai-responses'), 'authorization', KEYS.openai),
  );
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
  releaseSlow?.();
  await world?.close();
});

async function itemKeys(): Promise<ItemKeys> {
  const [user] = await world.deps.db.select().from(serverSchema.user);
  if (!user) throw new Error('no account');
  const record = (await page.evaluate(async () => (await fetch('/api/v1/vault')).json())) as VaultRecord;
  const raw = await unlockWithPassphrase(record, user.id, PASSPHRASE);
  return { key: await importVaultKey(raw), userId: user.id, keyVersion: record.key_version };
}

/** Writes a connection and its key the way the CLI would, then pushes them as this browser's session. */
async function connect(keys: ItemKeys, data: ConnectionData, secret?: string) {
  const items: Array<{ item_id: string; updated_at: number; deleted: boolean; ciphertext: string }> = [];
  const connectionId = crypto.randomUUID();
  items.push({
    item_id: connectionId,
    updated_at: Date.now(),
    deleted: false,
    ciphertext: await encryptItemData(keys, connectionId, 'connection', data),
  });
  if (secret) {
    const credentialId = crypto.randomUUID();
    items.push({
      item_id: credentialId,
      updated_at: Date.now(),
      deleted: false,
      ciphertext: await encryptItemData(keys, credentialId, 'credential', {
        connection_id: connectionId,
        secret,
        hint: keyHint(secret),
      }),
    });
  }
  const status = await page.evaluate(
    async (body) =>
      (
        await fetch('/api/v1/sync/push', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ items: body }),
        })
      ).status,
    items,
  );
  expect(status).toBe(200);
}

const model = (id: string) => ({ id, context_window: 128_000, tools: true });

describe('the Playground', () => {
  it('signs in with three browser-enabled connections and one that is not', async () => {
    await page.goto(world.origin);
    await signInWithGitHub(page);
    await page.getByRole('heading', { name: 'Create your vault' }).waitFor();
    await createVaultIn(page, PASSPHRASE);
    const keys = await itemKeys();
    await connect(
      keys,
      {
        provider: 'groq',
        label: 'Groq',
        models: [model('qwen-coder'), model('slow'), { ...model('llava'), vision: true }],
      },
      KEYS.groq,
    );
    await connect(
      keys,
      { provider: 'anthropic', label: 'Anthropic', models: [model('claude-x')] },
      KEYS.anthropic,
    );
    await connect(keys, { provider: 'openai', label: 'OpenAI', models: [model('gpt-x')] }, KEYS.openai);
    await connect(keys, { provider: 'ollama', label: 'Ollama', models: [model('llama3')], local: true });
    await page.reload();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Playground' }).click();
    await page.getByRole('heading', { name: 'Playground', exact: true }).waitFor();
    await page
      .getByLabel('Connection')
      .getByRole('option', { name: 'OpenAI' })
      .waitFor({ state: 'attached' });
    expect(await page.getByLabel('Connection').locator('option').allTextContents()).toEqual([
      'Anthropic',
      'Groq',
      'OpenAI',
    ]);
    await page.getByText('Use it through the CLI').waitFor();
    await expect.poll(() => page.getByText('Ollama').count()).toBeGreaterThan(0);
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(
      axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id),
    ).toEqual([]);
  });

  for (const [label, url, protocol] of [
    ['Groq', 'https://api.groq.com/openai/v1/chat/completions', 'openai-chat'],
    ['Anthropic', 'https://api.anthropic.com/v1/messages', 'anthropic-messages'],
    ['OpenAI', 'https://api.openai.com/v1/responses', 'openai-responses'],
  ] as const) {
    it(`streams an answer from ${label} (${protocol}) straight from the browser`, async () => {
      await page.getByRole('button', { name: 'New chat' }).click();
      await page.getByLabel('Connection').selectOption({ label });
      await page.getByLabel('System prompt').fill('Answer briefly.');
      await page.getByLabel('Temperature').fill('0.2');
      await page.getByLabel('Message').fill('Weather in Paris?');
      await page.getByRole('button', { name: 'Send' }).click();
      const conversation = page.getByRole('list', { name: 'Conversation' });
      await conversation.getByText(ANSWER).waitFor();
      await conversation
        .getByLabel('Answer stats')
        .getByText(/first token \d+ ms · total \d+ ms/)
        .waitFor();
      const call = seen.findLast((s) => s.url === url);
      expect(call, 'the provider was called directly').toBeDefined();
      expect(JSON.stringify(call?.body)).toContain('Weather in Paris?');
      expect(JSON.stringify(call?.body)).toContain('Answer briefly.');
      if (label === 'Anthropic')
        expect(call?.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    });
  }

  it('stops an answer that is still coming', async () => {
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByLabel('Connection').selectOption({ label: 'Groq' });
    await page.getByLabel('Model').selectOption('slow');
    await page.getByLabel('Message').fill('Take your time');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('list', { name: 'Conversation' }).getByText('Stopped.').waitFor();
    releaseSlow?.();
    await page.getByRole('button', { name: 'Send' }).waitFor();
  });

  it('copies the request as code without the key', async () => {
    await page.getByLabel('Model').selectOption('qwen-coder');
    await page.getByLabel('Message').fill('Hello there');
    for (const [button, expected] of [
      ['Copy as curl', 'curl -N "https://api.groq.com/openai/v1/chat/completions"'],
      ['Copy as JavaScript', 'process.env.CODEFREE_API_KEY'],
      ['Copy as Python', "os.environ['CODEFREE_API_KEY']"],
    ] as const) {
      await page.getByRole('button', { name: button }).click();
      const code = page.getByLabel('Request as code');
      await expect.poll(async () => (await code.textContent()) ?? '').toContain(expected);
      const text = (await code.textContent()) ?? '';
      expect(text).toContain('Hello there');
      expect(text).not.toContain(KEYS.groq);
    }
  });

  it('sends an image to a model with image input, and refuses images for a model without', async () => {
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByLabel('Connection').selectOption({ label: 'Groq' });
    await page.getByLabel('Model').selectOption('llava');
    const attach = page.getByLabel('Attach images');
    await attach.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await page.getByText("notes.txt isn't a PNG, JPEG, WebP or GIF image.").waitFor();
    await attach.setInputFiles({
      name: 'dot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(DOT, 'base64'),
    });
    await page.getByRole('list', { name: 'Attached images' }).getByRole('img', { name: 'dot.png' }).waitFor();
    await page.getByLabel('Message').fill('What is in this picture?');
    await page.getByRole('button', { name: 'Send' }).click();
    const conversation = page.getByRole('list', { name: 'Conversation' });
    await conversation.getByText(ANSWER).waitFor();
    await conversation.getByRole('list', { name: 'Images' }).getByRole('img', { name: 'dot.png' }).waitFor();
    // The request carries the image as an image part, before the text.
    const call = seen.findLast((s) => s.url === 'https://api.groq.com/openai/v1/chat/completions');
    const body = call?.body as { messages?: Array<{ role: string; content: unknown }> } | undefined;
    const last = body?.messages?.at(-1);
    expect(last).toMatchObject({
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${DOT}` } },
        { type: 'text', text: 'What is in this picture?' },
      ],
    });

    // A model without image input: the image is refused, and nothing is attached.
    await page.getByLabel('Model').selectOption('qwen-coder');
    await attach.setInputFiles({
      name: 'dot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(DOT, 'base64'),
    });
    await page.getByText("qwen-coder can't take images. Pick a model with image input.").waitFor();
    expect(await page.getByRole('list', { name: 'Attached images' }).count()).toBe(0);
  });

  it('keeps chats in this browser, encrypted, across a reload', async () => {
    await page.reload();
    await page.getByRole('heading', { name: 'Playground', exact: true }).waitFor();
    const saved = page.getByRole('list', { name: 'Saved chats' });
    const chat = saved.getByRole('button', { name: 'Weather in Paris?', exact: true });
    await chat.first().waitFor();
    expect(await chat.count()).toBe(3);
    await chat.first().click();
    await page.getByRole('list', { name: 'Conversation' }).getByText(ANSWER).waitFor();
    const stored = await page.evaluate(
      () =>
        new Promise<string>((resolve, reject) => {
          const open = indexedDB.open('codefree');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const all = open.result
              .transaction('playground_history')
              .objectStore('playground_history')
              .getAll();
            all.onsuccess = () => resolve(JSON.stringify(all.result));
          };
        }),
    );
    expect(stored).toContain('ciphertext');
    expect(stored).not.toContain('Paris');
    // Nothing of the chats reached Codefree.
    expect(JSON.stringify(await world.deps.db.select().from(serverSchema.syncItem))).not.toContain('Paris');
  });

  it('compares two models side by side, each with its stats, and keeps both answers in the history', async () => {
    const before = seen.length;
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    const lanes = [
      { lane: page.getByRole('region', { name: 'Model 1' }), label: 'Groq', model: 'qwen-coder' },
      { lane: page.getByRole('region', { name: 'Model 2' }), label: 'Anthropic', model: 'claude-x' },
    ];
    for (const { lane, label, model } of lanes) {
      await lane.getByLabel('Connection').selectOption({ label });
      await lane.getByLabel('Model', { exact: true }).selectOption(model);
    }
    await page.getByLabel('Message').fill('Compare the forecasts');
    await page.getByRole('button', { name: 'Send to all' }).click();
    for (const { lane } of lanes) {
      await lane.getByRole('list', { name: 'Answers' }).getByText(ANSWER).waitFor();
      await lane
        .getByLabel('Answer stats')
        .getByText(/first token \d+ ms · total \d+ ms/)
        .waitFor();
    }
    // One prompt, one call to each provider, both straight from the browser.
    const calls = seen.slice(before);
    expect(calls.map((c) => c.url).sort()).toEqual([
      'https://api.anthropic.com/v1/messages',
      'https://api.groq.com/openai/v1/chat/completions',
    ]);
    for (const call of calls) expect(JSON.stringify(call.body)).toContain('Compare the forecasts');
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(
      axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id),
    ).toEqual([]);

    // Saved as one encrypted chat with both lanes: it comes back whole after a reload.
    await page.reload();
    await page.getByRole('heading', { name: 'Playground', exact: true }).waitFor();
    await page
      .getByRole('list', { name: 'Saved chats' })
      .getByRole('button', { name: 'Compare: Compare the forecasts' })
      .click();
    for (const { lane, label, model } of lanes) {
      await lane.getByRole('list', { name: 'Answers' }).getByText(ANSWER).waitFor();
      expect(await lane.getByLabel('Connection').locator('option:checked').textContent()).toBe(label);
      expect(await lane.getByLabel('Model', { exact: true }).inputValue()).toBe(model);
    }
  });

  it('ran with no CSP violations or page errors', () => {
    expect(problems.filter((p) => !/Failed to load resource.*(401|404)|net::ERR_FAILED/.test(p))).toEqual([]);
  });
});
