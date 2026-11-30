// SPDX-License-Identifier: Apache-2.0
// The desktop app's security settings (doc/10-security.md, desktop). REVIEW REQUIRED (Electron security).
// The window shows only the app's own pages, served from app://codefree by the main process: no remote content.
// The renderer is sandboxed and isolated, with no Node; the preload exposes three functions (preload.ts). Links to
// https pages open in the user's browser; anything else is refused.

export const APP_SCHEME = 'app';
export const APP_HOST = 'codefree';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

/**
 * What a page may ask for: copying text (the Playground's "Copy as code"), and reaching the local gateway on this
 * computer (Chromium's Local Network Access; the CSP allows only http://127.0.0.1:*). Everything else is denied.
 */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  'clipboard-sanitized-write',
  'local-network-access',
]);

/** The renderer's settings. Each one is the safe choice; a test checks them on the running window. */
export function webPreferences(preload: string) {
  return {
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    experimentalFeatures: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    spellcheck: false,
  } as const;
}

/**
 * Settings for development and tests only: the CLI to run and the profile folder. An installed app ignores them, so
 * nothing in its environment can swap the CLI it runs (which holds the user's keys and session) or move its profile.
 */
export const DEVELOPMENT_SETTINGS = ['CODEFREE_DESKTOP_CLI', 'CODEFREE_DESKTOP_USER_DATA'] as const;

/** The environment the app reads its own settings from: without the development ones once it is installed. */
export function appSettings(
  env: Readonly<Record<string, string | undefined>>,
  packaged: boolean,
): Readonly<Record<string, string | undefined>> {
  if (!packaged) return env;
  const kept = { ...env };
  for (const name of DEVELOPMENT_SETTINGS) delete kept[name];
  return kept;
}

/** A page of the app itself. */
export function isAppUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST;
  } catch {
    return false;
  }
}

/** A link the user's browser may open: https, without credentials. Anything else gets null. */
export function externalUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}
