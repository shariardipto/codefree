// SPDX-License-Identifier: Apache-2.0
// The desktop app's main process (doc/07-clients.md, desktop). REVIEW REQUIRED (Electron security).
// One window with the web UI from app://codefree, the CLI as a sidecar, and the guards of security.ts on every
// web contents: no navigation away from the app, no new windows (https links open in the user's browser), no
// webviews, and no permissions beyond copying text.
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, protocol, session, shell, type WebContents } from 'electron';
import { CliBridge } from './bridge.js';
import { appHandler, securityHeaders } from './protocol.js';
import {
  ALLOWED_PERMISSIONS,
  APP_ORIGIN,
  APP_SCHEME,
  externalUrl,
  isAppUrl,
  webPreferences,
} from './security.js';
import { cliVersion, type DesktopStatus, findCli, runCli, type SignInStart, startSignIn } from './sidecar.js';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
  },
]);
app.enableSandbox();
// Tests keep their data out of the user's profile.
if (process.env.CODEFREE_DESKTOP_USER_DATA) app.setPath('userData', process.env.CODEFREE_DESKTOP_USER_DATA);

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
  const cli = findCli(process.env, process.resourcesPath, process.platform);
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
  protocol.handle(APP_SCHEME, appHandler(webDir, await securityHeaders(webDir), api));

  const allowed = (contents: WebContents | null, permission: string) =>
    Boolean(contents && isAppUrl(contents.getURL())) && ALLOWED_PERMISSIONS.has(permission);
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer) =>
    answer(allowed(contents, permission)),
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission) => allowed(contents, permission));

  ipcMain.handle('codefree:status', async (event): Promise<DesktopStatus> => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    const [version, signedIn] = await Promise.all([cliVersion(cli), bridge.signedIn()]);
    return {
      app: app.getVersion(),
      cli: version ? { version } : { error: 'The codefree CLI was not found or did not start.' },
      signedIn,
    };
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

  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'Codefree',
    show: process.env.CODEFREE_DESKTOP_HIDDEN !== '1',
    webPreferences: webPreferences(join(__dirname, 'preload.cjs')),
  });
  await window.loadURL(`${APP_ORIGIN}/`);
}

app.on('window-all-closed', () => app.quit());
start().catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
