// SPDX-License-Identifier: Apache-2.0
// The desktop app's main process (doc/07-clients.md, desktop). REVIEW REQUIRED (Electron security).
// One window with the web UI from app://codefree, the CLI as a sidecar, a tray for the gateway, and the guards of
// security.ts on every web contents: no navigation away from the app, no new windows (https links open in the
// user's browser), no webviews, and no permissions beyond copying text and reaching the local gateway.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  session,
  shell,
  Tray,
  type WebContents,
} from 'electron';
import { CliBridge } from './bridge.js';
import { appHandler, securityHeaders } from './protocol.js';
import {
  ALLOWED_PERMISSIONS,
  APP_ORIGIN,
  APP_SCHEME,
  appSettings,
  externalUrl,
  isAppUrl,
  webPreferences,
} from './security.js';
import {
  type Cli,
  cliVersion,
  type DesktopStatus,
  findCli,
  runCli,
  type SignInStart,
  startSignIn,
} from './sidecar.js';
import { type GatewayState, gatewayPort, gatewayRunning, trayMenu } from './tray.js';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
  },
]);
app.enableSandbox();
// The app's own settings; an installed app ignores the ones for development and tests (security.ts).
const settings = appSettings(process.env, app.isPackaged);
// `--smoke-test=<file>` (scripts/smoke.mjs; release.yml runs it on each system's packaged app): start hidden with a
// profile of its own, check that the UI renders and the CLI answers, write the result to <file>, and exit.
const smokeOut = process.argv.find((arg) => arg.startsWith('--smoke-test='))?.slice('--smoke-test='.length);
if (smokeOut) {
  process.env.CODEFREE_DESKTOP_HIDDEN = '1';
  app.setPath('userData', mkdtempSync(join(tmpdir(), 'codefree-smoke-')));
}
// Tests keep their data out of the user's profile.
if (settings.CODEFREE_DESKTOP_USER_DATA) app.setPath('userData', settings.CODEFREE_DESKTOP_USER_DATA);

function guard(contents: WebContents): void {
  const stay = (event: { preventDefault(): void }, url: string) => {
    if (!isAppUrl(url)) event.preventDefault();
  };
  contents.on('will-navigate', stay);
  contents.on('will-frame-navigate', (event) => stay(event, event.url));
  contents.on('will-redirect', stay);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const external = externalUrl(url);
    if (external) void shell.openExternal(external);
    return { action: 'deny' };
  });
}
app.on('web-contents-created', (_event, contents) => guard(contents));

async function start(): Promise<void> {
  await app.whenReady();
  const webDir = join(__dirname, 'web');
  const cli = findCli(settings, process.resourcesPath, process.platform);
  // The account API goes through the CLI, with its session (bridge.ts). Signing out is the CLI's `logout`, which
  // also clears what it keeps on this computer.
  const bridge = new CliBridge(cli);
  app.on('will-quit', () => bridge.close());
  const api = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/auth/sign-out' && request.method === 'POST') {
      await runCli(cli, ['logout', '--json']);
      return Response.json({ success: true });
    }
    if (pathname.startsWith('/api/v1/')) return bridge.api(request);
    return Response.json(
      { error: { code: 'not_found', message: 'Not in the desktop app: sign in with the CLI.' } },
      { status: 404 },
    );
  };
  // The chat's requests to the local gateway (ADR-040): only listing models and sending a chat, with a token this
  // process got from the CLI. The page never holds it, and needs no access to this computer's network.
  const CHAT_PATHS = new Map([
    ['models', 'GET'],
    ['chat/completions', 'POST'],
  ]);
  let chatTarget: Promise<{ url: string; token: string } | undefined> | undefined;
  const unavailable = (message: string) =>
    Response.json({ error: { code: 'gateway_unavailable', message } }, { status: 503 });
  const gateway = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.slice('/gateway/'.length);
    if (CHAT_PATHS.get(path) !== request.method)
      return Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });
    chatTarget ??= bridge.gateway().catch(() => undefined);
    const target = await chatTarget;
    if (!target) {
      chatTarget = undefined;
      return unavailable('The codefree CLI did not answer. Check that it is installed.');
    }
    try {
      const res = await fetch(`${target.url}/${path}`, {
        method: request.method,
        headers: { authorization: `Bearer ${target.token}`, 'content-type': 'application/json' },
        ...(request.method === 'POST' ? { body: await request.text() } : {}),
      });
      if (res.status === 401) chatTarget = undefined; // revoked: the next request gets a new one
      // The route header says which model answered: the playground shows it on each reply.
      const route = res.headers.get('x-codefree-route');
      return new Response(res.body, {
        status: res.status,
        headers: {
          'content-type': res.headers.get('content-type') ?? 'application/json',
          ...(route ? { 'x-codefree-route': route } : {}),
        },
      });
    } catch {
      return unavailable("The gateway isn't running. Start it from the tray.");
    }
  };
  // The signed catalog the CLI keeps, at its usual address: the pages check the signature themselves.
  const catalog = async (request: Request): Promise<Response> => {
    const copy = await bridge.catalog().catch(() => undefined);
    if (!copy) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const signature = new URL(request.url).pathname.endsWith('.sig');
    return new Response(signature ? copy.signature : copy.body, {
      headers: { 'content-type': signature ? 'text/plain; charset=utf-8' : 'application/json' },
    });
  };
  protocol.handle(APP_SCHEME, appHandler(webDir, await securityHeaders(webDir), api, gateway, catalog));

  const allowed = (contents: WebContents | null, permission: string) =>
    Boolean(contents && isAppUrl(contents.getURL())) && ALLOWED_PERMISSIONS.has(permission);
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer) =>
    answer(allowed(contents, permission)),
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission) => allowed(contents, permission));

  const port = gatewayPort(process.env);
  const state: GatewayState = { running: await gatewayRunning(port), port, busy: false };

  ipcMain.handle('codefree:status', async (event): Promise<DesktopStatus> => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    const [version, signedIn, running] = await Promise.all([
      cliVersion(cli),
      bridge.signedIn(),
      gatewayRunning(port),
    ]);
    return {
      app: app.getVersion(),
      cli: version ? { version } : { error: 'The codefree CLI was not found or did not start.' },
      signedIn,
      gateway: { running, port },
    };
  });
  // The local API key for apps, for the Keys page: the user's own key for their own apps (ADR-050).
  ipcMain.handle('codefree:api-key', async (event, rotate: unknown) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    return (await bridge.apiKey(rotate === true)) ?? null;
  });
  ipcMain.handle('codefree:agents', async (event) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    return bridge.agents();
  });
  ipcMain.handle('codefree:agent', async (event, action: unknown, tool: unknown) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    if (
      (action !== 'connect' && action !== 'undo') ||
      typeof tool !== 'string' ||
      !/^[a-z0-9-]{1,41}$/.test(tool)
    )
      throw new Error('Not a tool.');
    return bridge.agent(action, tool);
  });
  ipcMain.handle('codefree:analytics', async (event, range: unknown) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    if (typeof range !== 'string' || !/^(24h|7d|30d|90d)$/.test(range)) throw new Error('Not a range.');
    return bridge.analytics(range);
  });
  ipcMain.handle('codefree:logs', async (event, filter: unknown) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    const f = typeof filter === 'object' && filter !== null ? (filter as Record<string, unknown>) : {};
    const text = (v: unknown) => (typeof v === 'string' && v.length <= 200 ? v : undefined);
    return bridge.logs({
      range: text(f.range),
      provider: text(f.provider),
      model: text(f.model),
      tool: text(f.tool),
      status: f.status === 'ok' || f.status === 'error' ? f.status : undefined,
      limit: typeof f.limit === 'number' ? f.limit : undefined,
    });
  });
  ipcMain.handle('codefree:log-prompts', async (event, on: unknown) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    return bridge.logPrompts(on === true);
  });
  ipcMain.handle('codefree:health', async (event) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    return bridge.health();
  });
  ipcMain.handle('codefree:test-model', async (event, model: unknown, connection: unknown) => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    if (typeof model !== 'string' || model.length > 300) throw new Error('Not a model.');
    return bridge.testModel(model, typeof connection === 'string' ? connection : undefined);
  });
  let signingIn: Promise<SignInStart> | undefined;
  ipcMain.handle('codefree:sign-in', async (event): Promise<SignInStart> => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    signingIn ??= startSignIn(cli).then((started) => {
      if ('url' in started) {
        // The approval page opens in the user's browser (https only).
        const external = externalUrl(started.url);
        if (external) void shell.openExternal(external);
      } else signingIn = undefined;
      return started;
    });
    const started = await signingIn;
    // Once the code is shown, a later click starts a fresh sign-in (this one may have expired).
    signingIn = undefined;
    return started;
  });
  let window: BrowserWindow | null = null;
  const showWindow = async (path?: string) => {
    if (!window || window.isDestroyed()) {
      window = new BrowserWindow({
        width: 1280,
        height: 860,
        title: 'Codefree',
        show: process.env.CODEFREE_DESKTOP_HIDDEN !== '1',
        webPreferences: webPreferences(join(__dirname, 'preload.cjs')),
      });
      await window.loadURL(`${APP_ORIGIN}${path ?? '/'}`);
    } else if (path) {
      await window.loadURL(`${APP_ORIGIN}${path}`);
    }
    if (process.env.CODEFREE_DESKTOP_HIDDEN !== '1') {
      window.show();
      window.focus();
    }
  };
  app.on('second-instance', () => void showWindow());

  // The tray: the gateway through the CLI, checked on this computer every 10 s.
  let menu: Menu | undefined;
  const icon = nativeImage.createFromPath(
    join(__dirname, 'assets', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'),
  );
  // macOS tints a template image to suit the menu bar.
  if (process.platform === 'darwin') icon.setTemplateImage(true);
  const tray = new Tray(icon);
  const settle = async (want: boolean) => {
    for (let i = 0; i < 60 && (await gatewayRunning(port)) !== want; i++)
      await new Promise((done) => setTimeout(done, 250));
  };
  const change = async (args: string[], want: boolean) => {
    state.busy = true;
    draw();
    await runCli(cli, args);
    await settle(want);
    state.running = await gatewayRunning(port);
    state.busy = false;
    draw();
  };
  const actions = {
    start: () => void change(['gateway', 'start', '--background', '--json'], true),
    stop: () => void change(['gateway', 'stop', '--json'], false),
    open: () => void showWindow(),
    chat: () =>
      void (async () => {
        if (!state.running) await change(['gateway', 'start', '--background', '--json'], true);
        await showWindow('/chat');
      })(),
    // The local API key goes to the clipboard on the user's click only; the tray never shows it.
    copyKey: () =>
      void bridge.apiKey().then((answer) => {
        if (!answer) return;
        clipboard.writeText(answer.key);
        tray.setToolTip(`Codefree: API key copied (base URL ${answer.base_url})`);
      }),
    newKey: () =>
      void bridge.apiKey(true).then((answer) => {
        if (!answer) return;
        clipboard.writeText(answer.key);
        tray.setToolTip('Codefree: a new API key was copied; the old one stopped working');
      }),
    quit: () => app.quit(),
  };
  /** Today's numbers, through the CLI on this computer: no request to the server. */
  const refreshStats = async () => {
    const stats = (await bridge.signedIn().catch(() => false))
      ? await bridge.stats().catch(() => undefined)
      : undefined;
    if (JSON.stringify(stats) === JSON.stringify(state.stats)) return;
    if (stats) state.stats = stats;
    else delete state.stats;
    draw();
  };
  function draw() {
    menu = Menu.buildFromTemplate(trayMenu(state, actions));
    tray.setContextMenu(menu);
    tray.setToolTip(state.running ? `Codefree: gateway on port ${state.port}` : 'Codefree: gateway stopped');
  }
  draw();
  void refreshStats();
  setInterval(() => {
    void refreshStats();
    if (state.busy) return;
    void gatewayRunning(port).then((running) => {
      if (running === state.running || state.busy) return;
      state.running = running;
      draw();
    });
  }, 10_000).unref();
  tray.on('click', () => void showWindow());
  // For the tests, which drive the tray's items (test/tray.test.ts).
  (globalThis as { codefreeTrayMenu?: () => Menu | undefined }).codefreeTrayMenu = () => menu;

  await showWindow();
  if (smokeOut && window) {
    const result = await smoke(window, cli);
    writeFileSync(smokeOut, JSON.stringify(result));
    app.exit(result.ok ? 0 : 1);
  }
}

/** The packaged app's check: a page rendered, with the web CSP, and the bundled CLI ran. */
async function smoke(window: BrowserWindow, cli: Cli) {
  const read = (script: string) => window.webContents.executeJavaScript(script).catch(() => null);
  let heading = '';
  for (let i = 0; i < 240 && !heading; i++) {
    heading = String((await read("document.querySelector('h1, h2')?.textContent ?? ''")) ?? '');
    if (!heading) await new Promise((done) => setTimeout(done, 250));
  }
  const csp = await read("fetch('/').then((r) => r.headers.get('content-security-policy'))");
  const version = await cliVersion(cli);
  return {
    ok: Boolean(heading) && typeof csp === 'string' && csp.includes("default-src 'self'") && version !== null,
    app: app.getVersion(),
    cli: version,
    heading,
  };
}

// One app at a time: a second start shows the first one's window.
if (!app.requestSingleInstanceLock()) app.quit();
// Closing the window leaves the app in the tray; Quit in the tray ends it.
app.on('window-all-closed', () => {});
start().catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
