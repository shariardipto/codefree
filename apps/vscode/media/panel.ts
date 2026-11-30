// SPDX-License-Identifier: Apache-2.0
// The panel page's script (src/panel.ts has the CSP). It builds the DOM with createElement and textContent only:
// Trusted Types allow no HTML from strings. It shows what the extension sends (status, the agent's events, the files
// to review) and posts the user's clicks and tasks back.
import type { AgentEvent, PermissionRequest } from '@codefree/agent/types';
import type { AgentState } from '../src/agent.js';
import {
  decisionLabel,
  MODES,
  type PanelMessage,
  type PanelStatus,
  permissionChoices,
  type ToPanel,
} from '../src/panel.js';

declare function acquireVsCodeApi(): { postMessage(message: PanelMessage): void };

const vscode = acquireVsCodeApi();
const post = (message: PanelMessage) => vscode.postMessage(message);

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

function button(label: string, onClick: () => void, className?: string): HTMLButtonElement {
  const node = el('button', label, className);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

// ---------------------------------------------------------------------------------------------------------------
// Layout: status, the conversation, the files to review, and the box to write in.

const app = document.getElementById('app') as HTMLElement;
const statusBox = el('section', undefined, 'status');
const log = el('section', undefined, 'log');
log.setAttribute('aria-live', 'polite');
const review = el('section', undefined, 'review');
const composer = el('section', undefined, 'composer');
app.append(statusBox, log, review, composer);

const mode = el('select');
mode.setAttribute('aria-label', 'Mode');
for (const m of MODES) {
  const option = el('option', m.label);
  option.value = m.mode;
  mode.append(option);
}
mode.addEventListener('change', () =>
  post({ type: 'setMode', mode: mode.value as (typeof MODES)[number]['mode'] }),
);
const input = el('textarea');
input.rows = 3;
input.placeholder = 'Ask a question or describe a task. Ctrl+Enter sends.';
input.setAttribute('aria-label', 'Task');
const send = button('Send', () => {
  const text = input.value.trim();
  if (!text) return;
  post({ type: 'send', text });
  input.value = '';
});
const stop = button('Stop', () => post({ type: 'stop' }), 'secondary');
const fresh = button('New session', () => post({ type: 'newSession' }), 'link');
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    send.click();
  }
});
const actions = el('div', undefined, 'actions');
actions.append(mode, send, stop);
composer.append(input, actions, fresh);

// ---------------------------------------------------------------------------------------------------------------
// Status.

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

function renderStatus(status: PanelStatus) {
  const parts: HTMLElement[] = [];
  if (status.account) {
    const account = row('Signed in as', status.account.email);
    account.append(button('Sign out', () => post({ type: 'signOut' }), 'link'));
    parts.push(account);
  } else if (status.signingIn) {
    parts.push(
      el(
        'p',
        'Finish signing in in your browser. If the editor did not open by itself, enter the code it shows.',
      ),
      button('Enter the code', () => post({ type: 'enterCode' })),
      button('Start again', () => post({ type: 'signIn' }), 'secondary'),
    );
  } else {
    const account = row('Account', 'Not signed in (the agent works without one)');
    account.append(button('Sign in', () => post({ type: 'signIn' }), 'link'));
    parts.push(account);
  }
  if (status.engine.state !== 'running') {
    parts.push(row('Codefree CLI', CLI[status.cli.state], status.cli.detail));
    parts.push(row('Agent', ENGINE[status.engine.state], status.engine.detail));
    if (status.engine.state !== 'starting')
      parts.push(button('Start the agent', () => post({ type: 'startAgent' })));
  }
  statusBox.replaceChildren(...parts);
}

// ---------------------------------------------------------------------------------------------------------------
// The conversation.

const tools = new Map<string, HTMLElement>();

function diffView(diff: string): HTMLElement {
  const pre = el('pre', undefined, 'diff');
  for (const line of diff.split('\n')) {
    const kind =
      line.startsWith('+') && !line.startsWith('+++')
        ? 'add'
        : line.startsWith('-') && !line.startsWith('---')
          ? 'del'
          : '';
    pre.append(el('span', `${line}\n`, kind || undefined));
  }
  return pre;
}

function permissionCard(id: string, request: PermissionRequest): HTMLElement {
  const card = el('div', undefined, 'permission');
  if (request.kind === 'edit') {
    card.append(el('div', `Allow this edit to ${request.path ?? 'a file'}?`, 'title'));
    if (request.diff) card.append(diffView(request.diff));
  } else {
    card.append(el('div', 'Allow this command?', 'title'), el('pre', request.command ?? '', 'command'));
    if (request.risk !== 'safe')
      card.append(el('div', 'Not a known-safe command: it asks every time.', 'warning'));
  }
  const choices = el('div', undefined, 'choices');
  for (const decision of permissionChoices(request))
    choices.append(
      button(
        decisionLabel(request, decision),
        () => {
          post({ type: 'respond', permissionId: id, decision });
          choices.replaceChildren(el('div', `You chose: ${decisionLabel(request, decision)}`, 'answer'));
        },
        decision === 'deny' ? 'secondary' : undefined,
      ),
    );
  card.append(choices);
  return card;
}

function addEvent(event: AgentEvent) {
  switch (event.type) {
    case 'user':
      log.append(el('div', event.text, 'msg user'));
      break;
    case 'text':
      log.append(el('div', event.text, 'msg text'));
      break;
    case 'tool_call': {
      const node = el('div', undefined, 'tool');
      const detail = event.input.command ?? event.input.path ?? event.input.query ?? '';
      node.append(el('span', event.name, 'tool-name'), el('span', String(detail), 'tool-detail'));
      tools.set(event.id, node);
      log.append(node);
      break;
    }
    case 'tool_result': {
      const node = tools.get(event.id) ?? log.appendChild(el('div', undefined, 'tool'));
      node.classList.add(event.ok ? 'ok' : 'failed');
      const details = el('details');
      details.append(el('summary', event.ok ? 'Output' : 'Failed'), el('pre', event.output));
      node.append(details);
      break;
    }
    case 'permission':
      log.append(permissionCard(event.id, event.request));
      break;
    case 'file_changed':
      log.append(el('div', `${event.change === 'created' ? 'Created' : 'Changed'} ${event.path}`, 'file'));
      break;
    case 'done':
      if (event.reason !== 'completed')
        log.append(
          el(
            'div',
            event.reason === 'cancelled'
              ? 'Stopped.'
              : event.reason === 'max_turns'
                ? 'The agent stopped: too many steps for one task.'
                : `The agent stopped: ${event.error ?? 'something went wrong'}`,
            'msg notice',
          ),
        );
      break;
    default:
      return;
  }
  log.scrollTop = log.scrollHeight;
}

// ---------------------------------------------------------------------------------------------------------------
// The agent's state: running or not, the mode, and the files to review.

function renderAgent(state: AgentState) {
  mode.value = state.mode;
  send.disabled = state.running;
  stop.disabled = !state.running;
  fresh.disabled = state.running;
  if (state.changes.length === 0) {
    review.replaceChildren();
    return;
  }
  const list = el('ul');
  for (const file of state.changes) {
    const item = el('li');
    item.append(
      button(file.path, () => post({ type: 'diff', path: file.path }), 'link path'),
      el('span', file.change === 'created' ? 'new' : 'changed', 'badge'),
      button('Keep', () => post({ type: 'keep', paths: [file.path] }), 'small'),
      button('Undo', () => post({ type: 'undo', paths: [file.path] }), 'small secondary'),
    );
    if (state.running) for (const b of item.querySelectorAll('button')) b.disabled = true;
    list.append(item);
  }
  const all = el('div', undefined, 'actions');
  const keepAll = button('Keep all', () => post({ type: 'keepAll' }));
  const undoAll = button('Undo all', () => post({ type: 'undoAll' }), 'secondary');
  keepAll.disabled = undoAll.disabled = state.running;
  all.append(keepAll, undoAll);
  review.replaceChildren(el('h2', `Review the changes (${state.changes.length})`), list, all);
}

window.addEventListener('message', (event: MessageEvent<ToPanel>) => {
  const message = event.data;
  if (message?.type === 'status') renderStatus(message.status);
  else if (message?.type === 'event') addEvent(message.event);
  else if (message?.type === 'agent') renderAgent(message.state);
});
renderAgent({ running: false, mode: 'ask', changes: [] });
post({ type: 'ready' });
