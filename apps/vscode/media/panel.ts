// SPDX-License-Identifier: Apache-2.0
// The panel page's script (src/panel.ts has the CSP). It builds the DOM with createElement and textContent only:
// Trusted Types allow no HTML from strings. It shows the status the extension sends and posts the user's clicks.
import type { PanelMessage, PanelStatus } from '../src/panel.js';

declare function acquireVsCodeApi(): { postMessage(message: PanelMessage): void };

const vscode = acquireVsCodeApi();
const app = document.getElementById('app') as HTMLElement;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label: string, message: PanelMessage, secondary = false): HTMLButtonElement {
  const node = el('button', label, secondary ? 'secondary' : undefined);
  node.type = 'button';
  node.addEventListener('click', () => vscode.postMessage(message));
  return node;
}

const CLI: Record<PanelStatus['cli']['state'], string> = {
  unknown: 'Not checked yet',
  found: 'Ready',
  missing: 'Not installed',
  downloading: 'Downloading…',
  error: 'Problem',
};
const ENGINE: Record<PanelStatus['engine']['state'], string> = {
  stopped: 'Not started',
  starting: 'Starting…',
  running: 'Running',
  error: 'Stopped with an error',
};

function row(label: string, value: string, detail?: string): HTMLElement {
  const node = el('div', undefined, 'row');
  node.append(el('span', label, 'label'), el('span', value, 'value'));
  if (detail) node.append(el('div', detail, 'detail'));
  return node;
}

function render(status: PanelStatus) {
  const account = el('section');
  account.append(el('h2', 'Account'));
  if (status.account) {
    account.append(row('Signed in as', status.account.email), button('Sign out', { type: 'signOut' }, true));
  } else if (status.signingIn) {
    account.append(
      el(
        'p',
        'Finish signing in in your browser. If the editor did not open by itself, enter the code it shows.',
      ),
      button('Enter the code', { type: 'enterCode' }),
      button('Start again', { type: 'signIn' }, true),
    );
  } else {
    account.append(
      el('p', 'Sign in to sync your keys from Codefree. The agent works without an account too.'),
      button('Sign in', { type: 'signIn' }),
    );
  }

  const agent = el('section');
  agent.append(
    el('h2', 'Agent'),
    row('Codefree CLI', CLI[status.cli.state], status.cli.detail),
    row('Engine', ENGINE[status.engine.state], status.engine.detail),
  );
  if (status.engine.state !== 'running' && status.engine.state !== 'starting')
    agent.append(button('Start the agent', { type: 'startAgent' }));

  app.replaceChildren(account, agent);
}

window.addEventListener('message', (event: MessageEvent<{ type?: string; status?: PanelStatus }>) => {
  if (event.data?.type === 'status' && event.data.status) render(event.data.status);
});
vscode.postMessage({ type: 'ready' });
