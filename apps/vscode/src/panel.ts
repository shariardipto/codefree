// SPDX-License-Identifier: Apache-2.0
// The panel's webview page (doc/10-security.md: the webview CSP). REVIEW REQUIRED.
// Nothing runs in it but the extension's own script, loaded from the extension with a fresh nonce each render:
//   - default-src 'none'; scripts by nonce only; styles, images and fonts from the extension; no network at all.
//   - Trusted Types with no policies, so no HTML can be injected from a string: the script builds the DOM with
//     createElement and textContent only.
//   - No inline styles or event handlers, no eval, no forms, no frames.
// The page talks to the extension only by postMessage (PanelMessage, PanelStatus).

export interface PanelStatus {
  account?: { email: string };
  /** A sign-in is waiting for the browser. */
  signingIn: boolean;
  cli: { state: 'unknown' | 'found' | 'missing' | 'downloading' | 'error'; detail?: string };
  engine: { state: 'stopped' | 'starting' | 'running' | 'error'; detail?: string };
}

/** What the page sends the extension. */
export type PanelMessage =
  | { type: 'ready' }
  | { type: 'signIn' }
  | { type: 'enterCode' }
  | { type: 'signOut' }
  | { type: 'startAgent' };

export const PANEL_MESSAGES = new Set<PanelMessage['type']>([
  'ready',
  'signIn',
  'enterCode',
  'signOut',
  'startAgent',
]);

/** A nonce for one render: 18 random bytes, base64. */
export function newNonce(): string {
  let binary = '';
  for (const b of crypto.getRandomValues(new Uint8Array(18))) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function panelCsp(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${cspSource}`,
    `img-src ${cspSource}`,
    `font-src ${cspSource}`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join('; ');
}

const attr = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The page. `scriptUri` and `styleUri` are webview URIs of dist/media/panel.js and panel.css. */
export function panelHtml(options: {
  cspSource: string;
  nonce: string;
  scriptUri: string;
  styleUri: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${attr(panelCsp(options.cspSource, options.nonce))}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${attr(options.styleUri)}">
<title>Codefree</title>
</head>
<body>
<main id="app"></main>
<script nonce="${attr(options.nonce)}" src="${attr(options.scriptUri)}"></script>
</body>
</html>`;
}
