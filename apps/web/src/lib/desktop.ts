// SPDX-License-Identifier: Apache-2.0
// The web UI inside the desktop app (doc/07-clients.md, desktop). The app's preload gives the page
// `window.codefreeDesktop`; in a browser there is none. The desktop signs in through the codefree CLI, so its
// session is the CLI's: it syncs, but managing devices and the account stays on the web (doc/05, device sessions).

export interface DesktopStatus {
  app: string;
  cli: { version: string } | { error: string };
  signedIn: boolean;
  /** The local gateway, as the app sees it on this computer. */
  gateway: { running: boolean; port: number };
}

export type DesktopSignIn = { url: string; code: string } | { signedIn: true } | { error: string };

export interface DesktopBridge {
  status(): Promise<DesktopStatus>;
  signIn(): Promise<DesktopSignIn>;
  /** Approves the Playground's own pairing request with the gateway (only the app's origin, with this code). */
  approvePairing(code: string): Promise<{ paired: true } | { error: string }>;
}

/** The desktop app's bridge, or null in a browser. */
export function desktopBridge(): DesktopBridge | null {
  return (globalThis as { codefreeDesktop?: DesktopBridge }).codefreeDesktop ?? null;
}

/** How often the sign-in screen asks the app whether the CLI signed in: a local call, never to the server. */
export const SIGN_IN_POLL_MS = 1500;
