// SPDX-License-Identifier: Apache-2.0
// Desktop sign-in through the CLI (doc/07-clients.md, desktop; doc/05-accounts-sync.md, device sessions), end to
// end: a real API server (the web tests' world), the real CLI from source as the sidecar, and the built app. The app
// starts `codefree login`, the browser approves the code, and the app loads the account through the CLI's session;
// signing the CLI out signs the app out.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  let userHome = '';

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
    // The user's home folder, where the Agents page writes a tool's config.
    userHome = mkdtempSync(join(tmpdir(), 'codefree-desktop-user-'));
    temp.push(home, userData, userHome);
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
        const asked = JSON.parse(body || '{}') as Record<string, unknown> & {
          messages?: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
          stream?: boolean;
        };
        const { messages } = asked;
        const last = messages?.at(-1)?.content;
        const lastText = typeof last === 'string' ? last : (last?.find((p) => p.type === 'text')?.text ?? '');
        if (asked.stream) {
          // The playground streams: echo the text, then every setting the gateway passed on, then the usage.
          const images =
            typeof last === 'string' ? 0 : (last?.filter((p) => p.type === 'image_url').length ?? 0);
          const system = messages?.find((m) => m.role === 'system')?.content;
          const settings = [
            `t=${asked.temperature}`,
            `p=${asked.top_p}`,
            `max=${asked.max_tokens ?? asked.max_completion_tokens}`,
            `stop=${JSON.stringify(asked.stop)}`,
            `seed=${asked.seed}`,
            `json=${(asked.response_format as { type?: string } | undefined)?.type}`,
            `tools=${Array.isArray(asked.tools) ? asked.tools.length : 0}`,
            `system=${system}`,
            `images=${images}`,
          ].join(' ');
          const chunk = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
          const base = { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'echo-model' };
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(
            chunk({
              ...base,
              choices: [{ index: 0, delta: { role: 'assistant', content: `echo: ${lastText}` } }],
            }),
          );
          res.write(chunk({ ...base, choices: [{ index: 0, delta: { content: ` [${settings}]` } }] }));
          res.write(chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
          res.write(
            chunk({
              ...base,
              choices: [],
              usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
            }),
          );
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            id: 'c1',
            object: 'chat.completion',
            created: 1,
            model: 'echo-model',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: `echo: ${lastText}` },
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
      HOME: userHome,
      USERPROFILE: userHome,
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

    // The playground: every setting reaches the model, attachments go with the message, and the reply shows the
    // model that answered, its time and its tokens (ADR-050).
    await page.getByLabel('Temperature').fill('0.3');
    await page.getByLabel('Top-p').fill('0.9');
    await page.getByLabel('Max tokens').fill('50');
    await page.getByLabel('Stop sequences').fill('END');
    await page.getByLabel('Seed').fill('7');
    await page.getByLabel('System prompt').fill('Be brief');
    await page.getByRole('switch', { name: 'JSON mode' }).click();
    await page.getByRole('switch', { name: 'Tools' }).click();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    // An image goes with the message, downscaled; this model isn't known to read images, and the app says so.
    await page
      .getByLabel('Attach images or text files')
      .setInputFiles([{ name: 'dot.png', mimeType: 'image/png', buffer: png }]);
    await page.getByText('Attached: 1 image').waitFor();
    await page.getByLabel('Message', { exact: true }).fill('look at this');
    await page.getByRole('button', { name: 'Send' }).click();
    await page
      .getByRole('alert')
      .getByText('lacks image input', { exact: false })
      .waitFor({ timeout: 30_000 });
    // The refused message comes back to the draft, with its image; clear both to go on.
    await expect
      .poll(async () => page.getByLabel('Message', { exact: true }).inputValue())
      .toBe('look at this');
    await page.getByRole('button', { name: 'Remove attachments' }).click();

    // A text file is inlined, and every setting reaches the model.
    await page
      .getByLabel('Attach images or text files')
      .setInputFiles([
        { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\nremember this') },
      ]);
    await page.getByText('Attached: 0 images, notes.md').waitFor();
    await page.getByLabel('Message', { exact: true }).fill('settings check');
    await page.getByRole('button', { name: 'Send' }).click();
    await page
      .getByText(
        '[t=0.3 p=0.9 max=50 stop=["END"] seed=7 json=json_object tools=1 system=Be brief images=0]',
        {
          exact: false,
        },
      )
      .waitFor({ timeout: 30_000 });
    await page.getByText('remember this', { exact: false }).first().waitFor();
    await expect
      .poll(async () => page.getByTestId('reply-meta').last().textContent())
      .toMatch(/echo-model.* ms · 11 in, 7 out/);

    await click('Stop the gateway');
    await expect.poll(labels, { timeout: 60_000 }).toContain('Gateway: stopped');
  });

  it("shows this computer's analytics and request log, and keeps prompts only when turned on", async () => {
    const page = (await app?.firstWindow()) as Page;
    const main = page.getByRole('navigation', { name: 'Main' });
    await main.getByRole('link', { name: 'Usage', exact: true }).click();
    // The chats above went through this computer's gateway.
    await expect
      .poll(async () => page.getByTestId('device-totals').textContent(), { timeout: 30_000 })
      .toMatch(/[1-9]\d* calls, \d+% succeeded/);
    await page.getByRole('img', { name: 'Calls per hour' }).waitFor();
    const log = page.getByRole('table', { name: 'Requests from this computer, newest first' });
    await log.getByText('echo-model', { exact: false }).first().waitFor();
    // Failed calls only: the image the model couldn't read was refused before any call, so none.
    await page.getByLabel('Result').selectOption('error');
    await page.getByText('No requests match.').waitFor();
    await page.getByLabel('Result').selectOption('');
    const prompts = page.getByRole('switch', { name: 'Keep prompts on this computer' });
    expect(await prompts.getAttribute('aria-checked')).toBe('false');
    await prompts.click();
    await expect.poll(async () => prompts.getAttribute('aria-checked')).toBe('true');
    await page.reload();
    await expect
      .poll(async () =>
        page.getByRole('switch', { name: 'Keep prompts on this computer' }).getAttribute('aria-checked'),
      )
      .toBe('true');
  });

  it('connects a coding tool from the Agents page, and undoes it', async () => {
    const page = (await app?.firstWindow()) as Page;
    const main = page.getByRole('navigation', { name: 'Main' });
    await main.getByRole('link', { name: 'Tools', exact: true }).click();
    const agents = page.getByRole('list', { name: 'Agents' });
    const codex = agents.getByRole('listitem').filter({ hasText: /^Codex/ });
    await codex.getByText('Not found').waitFor({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Connect Codex' }).click();
    await page.getByText(/Configured Codex: /).waitFor({ timeout: 30_000 });
    await codex.getByText('Connected').waitFor();
    const config = join(userHome, '.codex', 'config.toml');
    expect(readFileSync(config, 'utf8')).toContain('codefree');
    // A tool that keeps its settings itself gets the values to paste.
    await page.getByRole('button', { name: 'Connect Cursor' }).click();
    await page.getByText("Open Cursor's settings and enter these:").waitFor({ timeout: 30_000 });
    await page.getByText(/cfk_/).first().waitFor();
    // Undo removes the file Codefree created.
    await page.getByRole('button', { name: 'Undo Codex' }).click();
    await page.getByText('Removed the config Codefree wrote for Codex.').waitFor({ timeout: 30_000 });
    expect(existsSync(config)).toBe(false);
    await codex.getByText('Connected').waitFor({ state: 'detached' });
  });

  it('is signed out when the CLI signs out', async () => {
    const page = (await app?.firstWindow()) as Page;
    await runCli('logout', '--json');
    await page.reload();
    await page.getByRole('button', { name: 'Sign in with the CLI' }).waitFor();
  });
});
