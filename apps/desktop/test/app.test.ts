// SPDX-License-Identifier: Apache-2.0
// The desktop app running (doc/07-clients.md, desktop; doc/10-security.md): Playwright starts the built app with
// its window hidden, the web UI loads from app://codefree, the page reaches the CLI sidecar through the preload, and
// the security settings hold on the live window. Linux needs a display (CI runs the tests under xvfb).
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ElectronApplication, _electron as electron, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// No trailing separator: on Windows a trailing backslash would escape the argument's closing quote.
const APP_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FAKE_CLI = fileURLToPath(new URL('./support/fake-cli.mjs', import.meta.url));
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY;

let app: ElectronApplication;
let page: Page;
let gatewayPort = 0;

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

declare global {
  interface Window {
    codefreeDesktop?: {
      status(): Promise<unknown>;
      signIn(): Promise<unknown>;
    };
  }
}

describe.skipIf(noDisplay)('the desktop app', () => {
  beforeAll(async () => {
    const env = { ...process.env } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    gatewayPort = await freePort();
    app = await electron.launch({
      executablePath: ELECTRON,
      args: [APP_DIR],
      env: {
        ...env,
        CODEFREE_DESKTOP_HIDDEN: '1',
        CODEFREE_GATEWAY_PORT: String(gatewayPort),
        CODEFREE_DESKTOP_USER_DATA: mkdtempSync(join(tmpdir(), 'codefree-desktop-data-')),
        CODEFREE_DESKTOP_CLI: JSON.stringify([process.execPath, FAKE_CLI]),
      },
    });
    page = await app.firstWindow();
    // Links the user opens go to their browser: recorded here instead.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
  }, 240_000);

  afterAll(async () => {
    await app?.close();
  });

  it('loads the web UI from app://codefree, signed out until the CLI signs in', async () => {
    await page.getByRole('button', { name: 'Sign in with the CLI' }).waitFor();
    expect(await page.getByRole('button', { name: 'Continue with GitHub' }).count()).toBe(0);
    expect(page.url()).toBe('app://codefree/');
    const csp = await page.evaluate(async () => (await fetch('/')).headers.get('content-security-policy'));
    expect(csp).toContain("default-src 'self'");
    // The page talks to its own origin only: the chat reaches the gateway through the app (ADR-040).
    expect(csp).toContain("connect-src 'self';");
  });

  it('reaches the CLI sidecar through the preload, and nothing else', async () => {
    expect(await page.evaluate(() => window.codefreeDesktop?.status())).toEqual({
      app: '0.1.0',
      cli: { version: '9.9.9-test' },
      signedIn: false,
      gateway: { running: false, port: gatewayPort },
    });
    expect(
      await page.evaluate(() => [
        typeof (globalThis as { require?: unknown }).require,
        typeof (globalThis as { process?: unknown }).process,
        Object.keys(window.codefreeDesktop ?? {}),
      ]),
    ).toEqual([
      'undefined',
      'undefined',
      [
        'status',
        'signIn',
        'apiKey',
        'health',
        'agents',
        'agent',
        'analytics',
        'logs',
        'logPrompts',
        'testModel',
      ],
    ]);
  });

  it('puts the gateway in the tray, and the chat reaches it only through the app (no page access, no pairing)', async () => {
    const labels = await app.evaluate(() =>
      (globalThis as { codefreeTrayMenu?: () => Electron.Menu | undefined })
        .codefreeTrayMenu?.()
        ?.items.map((item) => item.label),
    );
    expect(labels).toEqual([
      'Gateway: stopped',
      'Start the gateway',
      '',
      'Copy the API key for apps',
      'New API key for apps',
      '',
      'Open Codefree',
      'Open the chat',
      '',
      'Quit Codefree',
    ]);
    // The chat's proxy answers only the two calls the chat makes, on the app's own origin.
    expect(await page.evaluate(async () => (await fetch('/gateway/local/status')).status)).toBe(404);
    expect(
      await page.evaluate(async () => (await fetch('/gateway/chat/completions', { method: 'GET' })).status),
    ).toBe(404);
  });

  it('runs the window isolated and sandboxed, with no Node', async () => {
    // contextBridge refuses to work without context isolation, so a working bridge proves it is on; the page has
    // no Node (above). Electron has no getter for the settings, so the rest is checked where it shows.
    expect(await page.evaluate(() => typeof window.codefreeDesktop?.status)).toBe('function');
    expect(
      await page.evaluate(() => {
        const view = document.createElement('webview');
        document.body.append(view);
        const works = typeof (view as unknown as { loadURL?: unknown }).loadURL === 'function';
        view.remove();
        return works;
      }),
    ).toBe(false);
    // The renderer runs in the OS sandbox (Electron reports it on Windows and macOS).
    const sandboxed = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const pid = BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId();
      return electronApp.getAppMetrics().find((m) => m.pid === pid)?.sandboxed;
    });
    if (process.platform !== 'linux') expect(sandboxed).toBe(true);
  });

  it('loads no remote content, opens no windows, and grants no permissions', async () => {
    expect(
      await page.evaluate(() =>
        fetch('https://example.com/').then(
          () => 'loaded',
          () => 'blocked',
        ),
      ),
    ).toBe('blocked');

    await page.evaluate(() => {
      location.href = 'https://example.com/';
    });
    await page.waitForTimeout(500);
    expect(page.url()).toBe('app://codefree/');

    expect(await page.evaluate(() => window.open('https://example.com/docs') === null)).toBe(true);
    expect(await page.evaluate(() => window.open('file:///etc/passwd') === null)).toBe(true);
    expect(app.windows()).toHaveLength(1);
    expect(await app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual([
      'https://example.com/docs',
    ]);

    expect(
      await page.evaluate(async () => (await navigator.permissions.query({ name: 'notifications' })).state),
    ).toBe('denied');
  });

  it('answers its smoke test, as the release runs it on the packaged app', async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'codefree-smoke-')), 'result.json');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CODEFREE_DESKTOP_CLI: JSON.stringify([process.execPath, FAKE_CLI]),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const exit = await new Promise<number>((done) =>
      execFile(ELECTRON, [APP_DIR, `--smoke-test=${out}`], { env, timeout: 90_000 }, (error) =>
        done(error ? 1 : 0),
      ),
    );
    expect(exit).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
      ok: true,
      app: '0.1.0',
      cli: '9.9.9-test',
      heading: 'Sign in to Codefree',
    });
  });
});
