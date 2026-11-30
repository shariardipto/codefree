// SPDX-License-Identifier: Apache-2.0
// The desktop app's main process (doc/07-clients.md, desktop). REVIEW REQUIRED (Electron security).
// One window with the web UI from app://codefree, the CLI as a sidecar, and the guards of security.ts on every
// web contents: no navigation away from the app, no new windows (https links open in the user's browser), no
// webviews, and no permissions beyond copying text.
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, protocol, session, shell, type WebContents } from 'electron';
import { appHandler, securityHeaders } from './protocol.js';
import {
  ALLOWED_PERMISSIONS,
  APP_ORIGIN,
  APP_SCHEME,
  externalUrl,
  isAppUrl,
  webPreferences,
} from './security.js';
import { cliVersion, type DesktopStatus, findCli } from './sidecar.js';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
  },
]);
app.enableSandbox();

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

/** Until sign-in through the CLI (P3-11b), the app's API answers as signed out, so the UI says so. */
async function signedOut(): Promise<Response> {
  return Response.json(
    { error: { code: 'unauthenticated', message: 'Sign in with the CLI: run `codefree login`.' } },
    { status: 401 },
  );
}

async function start(): Promise<void> {
  await app.whenReady();
  const webDir = join(__dirname, 'web');
  protocol.handle(APP_SCHEME, appHandler(webDir, await securityHeaders(webDir), signedOut));

  const allowed = (contents: WebContents | null, permission: string) =>
    Boolean(contents && isAppUrl(contents.getURL())) && ALLOWED_PERMISSIONS.has(permission);
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer) =>
    answer(allowed(contents, permission)),
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission) => allowed(contents, permission));

  const cli = findCli(process.env, process.resourcesPath, process.platform);
  ipcMain.handle('codefree:status', async (event): Promise<DesktopStatus> => {
    if (!isAppUrl(event.senderFrame?.url)) throw new Error('Only the app may ask.');
    const version = await cliVersion(cli);
    return {
      app: app.getVersion(),
      cli: version ? { version } : { error: 'The codefree CLI was not found or did not start.' },
    };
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
