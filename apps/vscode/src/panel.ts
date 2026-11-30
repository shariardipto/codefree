// SPDX-License-Identifier: Apache-2.0
// The panel's webview page (doc/10-security.md: the webview CSP). REVIEW REQUIRED.
// Nothing runs in it but the extension's own script, loaded from the extension with a fresh nonce each render:
//   - default-src 'none'; scripts by nonce only; styles, images and fonts from the extension; no network at all.
//   - Trusted Types with no policies, so no HTML can be injected from a string: the script builds the DOM with
//     createElement and textContent only.
//   - No inline styles or event handlers, no eval, no forms, no frames.
// The page and the extension talk only by postMessage. The extension acts only on messages parsePanelMessage accepts.
import type { AgentEvent, AgentMode, PermissionDecision, PermissionRequest } from '@codefree/agent/types';
import type { AgentState } from './agent.js';

export interface PanelStatus {
  account?: { email: string };
  /** A sign-in is waiting for the browser. */
  signingIn: boolean;
  cli: { state: 'unknown' | 'found' | 'missing' | 'downloading' | 'error'; detail?: string };
  engine: { state: 'stopped' | 'starting' | 'running' | 'error'; detail?: string };
}

/** What the extension sends the page. */
export type ToPanel =
  | { type: 'status'; status: PanelStatus }
  | { type: 'event'; event: AgentEvent }
  | { type: 'agent'; state: AgentState };

/** What the page sends the extension. */
export type PanelMessage =
  | { type: 'ready' }
  | { type: 'signIn' }
  | { type: 'enterCode' }
  | { type: 'signOut' }
  | { type: 'startAgent' }
  | { type: 'send'; text: string }
  | { type: 'setMode'; mode: AgentMode }
  | { type: 'stop' }
  | { type: 'respond'; permissionId: string; decision: PermissionDecision }
  | { type: 'diff'; path: string }
  | { type: 'keep'; paths: string[] }
  | { type: 'undo'; paths: string[] }
  | { type: 'keepAll' }
  | { type: 'undoAll' }
  | { type: 'newSession' };

export const MODES: ReadonlyArray<{ mode: AgentMode; label: string }> = [
  { mode: 'ask', label: 'Ask before edits' },
  { mode: 'auto', label: 'Edit automatically' },
  { mode: 'plan', label: 'Plan' },
];

const DECISIONS = new Set<PermissionDecision>(['allow', 'allow_session', 'deny']);
const BARE = new Set([
  'ready',
  'signIn',
  'enterCode',
  'signOut',
  'startAgent',
  'stop',
  'keepAll',
  'undoAll',
  'newSession',
]);
const MAX_TEXT = 100_000;

const isText = (v: unknown, max = 4096): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

/** The page's message, if it is one the extension knows, with every field checked; otherwise undefined. */
export function parsePanelMessage(raw: unknown): PanelMessage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  if (typeof m.type !== 'string') return undefined;
  if (BARE.has(m.type)) return { type: m.type } as PanelMessage;
  switch (m.type) {
    case 'send':
      return isText(m.text, MAX_TEXT) ? { type: 'send', text: m.text } : undefined;
    case 'setMode':
      return MODES.some((x) => x.mode === m.mode)
        ? { type: 'setMode', mode: m.mode as AgentMode }
        : undefined;
    case 'respond':
      return isText(m.permissionId, 200) && DECISIONS.has(m.decision as PermissionDecision)
        ? { type: 'respond', permissionId: m.permissionId, decision: m.decision as PermissionDecision }
        : undefined;
    case 'diff':
      return isText(m.path) ? { type: 'diff', path: m.path } : undefined;
    case 'keep':
    case 'undo':
      return Array.isArray(m.paths) && m.paths.length <= 1000 && m.paths.every((p) => isText(p))
        ? { type: m.type, paths: m.paths as string[] }
        : undefined;
    default:
      return undefined;
  }
}

/** The answers a permission offers. A risky command is allowed once at a time: it always asks again. */
export function permissionChoices(request: PermissionRequest): PermissionDecision[] {
  if (request.kind === 'command' && request.risk !== 'safe') return ['allow', 'deny'];
  return ['allow', 'allow_session', 'deny'];
}

export function decisionLabel(request: PermissionRequest, decision: PermissionDecision): string {
  if (decision === 'deny') return 'Deny';
  if (decision === 'allow') return request.kind === 'edit' ? 'Allow this edit' : 'Run it';
  return request.kind === 'edit' ? 'Allow edits for this session' : 'Allow safe commands for this session';
}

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
