// SPDX-License-Identifier: Apache-2.0
// Desktop sign-in through the CLI (doc/07-clients.md, desktop; doc/05-accounts-sync.md, device sessions), end to
// end: a real API server (the web tests' world), the real CLI from source as the sidecar, and the built app. The app
// starts `codefree login`, the browser approves the code, and the app loads the account through the CLI's session;
// signing the CLI out signs the app out.
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverSchema } from '@codefree/db';
import { type ElectronApplication, _electron as electron, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWebWorld, routeGitHubAuthorize, signInWithGitHub } from '../../web/test/world.js';

const APP_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLI_MAIN = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY;

/** Bun's own executable, so the app can run the CLI from source without a shell. */
function bunExecutable(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codefree-bun-'));
  try {
    const script = join(dir, 'where.ts');
    writeFileSync(script, 'console.log(process.execPath);\n');
    const out = execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['-y', 'bun@1.4.5', script], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    return out.trim().split(/\r?\n/).at(-1) as string;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

type TrayMenu = () => Electron.Menu | undefined;

let world: Awaited<ReturnType<typeof createWebWorld>>;
let app: ElectronApplication | undefined;
const temp: string[] = [];

describe.skipIf(noDisplay)('desktop sign-in through the CLI', () => {
  let web: Page;
  let cliEnv: Record<string, string>;
  let runCli: (...args: string[]) => Promise<string>;
  let gatewayPort = 0;
  /** A model server on this computer, as Ollama would be: tests never call a real provider. */
  let model: Server;
  let modelPort = 0;

  beforeAll(async () => {
    world = await createWebWorld();
    const context = await world.browser.newContext();
    await routeGitHubAuthorize(context);
    web = await context.newPage();
    await web.goto(`${world.origin}/signin`);
    await signInWithGitHub(web);
    await web.getByRole('heading', { name: /^Welcome/ }).waitFor();

    const bun = bunExecutable();
    const home = mkdtempSync(join(tmpdir(), 'codefree-desktop-home-'));
    const userData = mkdtempSync(join(tmpdir(), 'codefree-desktop-data-'));
    temp.push(home, userData);
    const env = { ...process.env } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    gatewayPort = await freePort();
    model = createHttpServer((req, res) => {
      if (req.url === '/v1/models') {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ data: [{ id: 'echo-model' }] }));
        return;
      }
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const { messages } = JSON.parse(body || '{}') as { messages?: Array<{ content: string }> };
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            id: 'c1',
            object: 'chat.completion',
            created: 1,
            model: 'echo-model',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: `echo: ${messages?.at(-1)?.content ?? ''}` },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
          }),
        );
      });
    });
    await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
    modelPort = (model.address() as { port: number }).port;
    cliEnv = {
      ...env,
      CODEFREE_HOME: home,
      CODEFREE_SERVER: world.origin,
      CODEFREE_GATEWAY_PORT: String(gatewayPort),
      CI: 'true',
    };
    // Never synchronously: the API server runs in this process and must keep answering the CLI.
    runCli = (...args) =>
      new Promise((done, fail) =>
        execFile(bun, [CLI_MAIN, ...args], { env: cliEnv, encoding: 'utf8' }, (error, stdout, stderr) =>
          error ? fail(new Error(stderr || error.message)) : done(stdout),
        ),
      );
    app = await electron.launch({
      executablePath: ELECTRON,
      args: [APP_DIR],
      env: {
        ...cliEnv,
        CODEFREE_DESKTOP_HIDDEN: '1',
        CODEFREE_DESKTOP_USER_DATA: userData,
        CODEFREE_DESKTOP_CLI: JSON.stringify([bun, CLI_MAIN]),
      },
    });
    // The approval page would open in the user's browser: the test approves from its own page instead.
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {};
    });
  }, 300_000);

  afterAll(async () => {
    await runCli?.('gateway', 'stop').catch(() => {});
    model?.close();
    await app?.close();
    await world?.close();
    for (const dir of temp) rmSync(dir, { recursive: true, force: true });
  });

  it('signs in with the CLI, and loads the account through its session', async () => {
    const page = (await app?.firstWindow()) as Page;
    await page.getByRole('button', { name: 'Sign in with the CLI' }).click();
    const code = (await page.locator('strong.font-mono').textContent())?.trim() ?? '';
    expect(code).not.toBe('');

    // The user approves the code in their browser, signed in to the web app.
    const approved = await web.evaluate(async (userCode) => {
      await fetch(`/api/auth/device?user_code=${encodeURIComponent(userCode)}`);
      const res = await fetch('/api/auth/device/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userCode }),
      });
      return res.status;
    }, code);
    expect(approved).toBe(200);

    // The CLI stores its session; the app notices, reloads, and the account comes through the bridge: straight to
    // the dashboard, with nothing to unlock (ADR-041).
    await page.getByRole('heading', { name: /^Welcome/ }).waitFor({ timeout: 60_000 });
    const devices = await world.deps.db.select().from(serverSchema.device);
    expect(devices.map((d) => d.kind).sort()).toEqual(['cli', 'web']);
    expect(JSON.parse(await runCli('whoami', '--json'))).toMatchObject({ email: 'ada@example.com' });
  });

  it('drives the gateway from the tray, connects a provider and picks a model in the app, and chats through it', async () => {
    const page = (await app?.firstWindow()) as Page;
    const electronApp = app as ElectronApplication;
    await page.getByRole('navigation', { name: 'Main' }).waitFor();

    const labels = () =>
      electronApp.evaluate(() =>
        (globalThis as { codefreeTrayMenu?: TrayMenu }).codefreeTrayMenu?.()?.items.map((item) => item.label),
      );
    const click = (label: string) =>
      electronApp.evaluate((_electron, wanted) => {
        const item = (globalThis as { codefreeTrayMenu?: TrayMenu })
          .codefreeTrayMenu?.()
          ?.items.find((i) => i.label === wanted);
        item?.click();
      }, label);

    await expect.poll(labels).toContain('Gateway: stopped');
    await click('Start the gateway');
    await expect.poll(labels, { timeout: 60_000 }).toContain(`Gateway: running on port ${gatewayPort}`);

    // The chat reaches the gateway through the app: the CLI gave the app a token, which the page never sees.
    await click('Open the chat');
    await page.waitForURL('app://codefree/chat');
    await page.getByRole('heading', { name: 'Chat' }).waitFor();
    await page.getByText('No models yet').waitFor({ timeout: 30_000 });
    const tokens = JSON.parse(await runCli('tokens', 'list', '--json')) as Array<{
      tool: string;
      revoked: boolean;
    }>;
    expect(tokens).toContainEqual(expect.objectContaining({ tool: 'desktop', revoked: false }));
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('cfk_');

    // Connect a model server on this computer from the app's own Providers page, and pick its model.
    const main = page.getByRole('navigation', { name: 'Main' });
    await main.getByRole('link', { name: 'Providers', exact: true }).click();
    await page.getByRole('button', { name: 'Another address' }).click();
    await page.getByLabel('Address', { exact: true }).fill(`http://127.0.0.1:${modelPort}/v1`);
    await page.getByLabel('API key', { exact: true }).fill('sk-local-key');
    await page.getByLabel('Models').fill('echo-model');
    await page.getByLabel('On my computer or network (like Ollama or LM Studio)').check();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByText('Key …-key').waitFor({ timeout: 30_000 });
    await main.getByRole('link', { name: 'Models', exact: true }).click();
    await page
      .getByRole('listitem')
      .filter({ hasText: 'echo-model' })
      .getByRole('button', { name: 'Use' })
      .click();
    await page.getByText('In use: echo-model').waitFor({ timeout: 30_000 });
    // The CLI read the change (the bridge reads after each one) and the running gateway reloaded.
    await expect
      .poll(async () => JSON.parse(await runCli('profiles', 'list', '--json')) as unknown[], {
        timeout: 30_000,
      })
      .toEqual([expect.objectContaining({ name: 'coding', models: ['echo-model'] })]);

    // The Models table's Test: one short request from this computer, through the app's CLI (ADR-050).
    const row = page
      .getByRole('region', { name: 'Free models' })
      .getByRole('row')
      .filter({ hasText: 'echo-model' });
    await row.getByRole('button', { name: 'Test' }).click();
    await row.getByText(/Answered in/).waitFor({ timeout: 30_000 });
    await page.getByText('Health is live from this computer.').waitFor();

    // Chat with it, from this computer to the model server, through the app and the local gateway.
    await main.getByRole('link', { name: 'Chat', exact: true }).click();
    await page.getByLabel('Model').selectOption('codefree/coding');
    await page.getByLabel('Message', { exact: true }).fill('hello from the desktop');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByText('echo: hello from the desktop').waitFor({ timeout: 30_000 });

    await click('Stop the gateway');
    await expect.poll(labels, { timeout: 60_000 }).toContain('Gateway: stopped');
  });

  it('is signed out when the CLI signs out', async () => {
    const page = (await app?.firstWindow()) as Page;
    await runCli('logout', '--json');
    await page.reload();
    await page.getByRole('button', { name: 'Sign in with the CLI' }).waitFor();
  });
});
