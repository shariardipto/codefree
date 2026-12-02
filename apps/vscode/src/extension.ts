// SPDX-License-Identifier: Apache-2.0
// The extension's entry (doc/07-clients.md, VS Code). Only this file imports the vscode module. What it wires up is
// plain code with its own tests: sign-in (connect.ts), the CLI and `serve --stdio` (cli.ts), the agent and its review
// (agent.ts), the prompts for "Ask about this" and "Fix with Codefree" (prompts.ts), the panel page and its CSP
// (panel.ts) and the API address (server.ts).

import { PROVIDERS } from '@codefree/registry';
import * as vscode from 'vscode';
import { AgentController } from './agent.js';
import { cliTarget, downloadCli, downloadedCli, findCli, type Serve, startServe } from './cli.js';
import { Connect } from './connect.js';
import { InlineCompleter } from './inline.js';
import {
  newNonce,
  type PanelMessage,
  type PanelStatus,
  panelHtml,
  parsePanelMessage,
  type ToPanel,
} from './panel.js';
import { askAboutPrompt, fixPrompt } from './prompts.js';
import { resolveServer } from './server.js';
import {
  askModel,
  connectProvider,
  describeAnswer,
  describeUsage,
  listModels,
  modelDescription,
  usageSummary,
  useModel,
} from './settings.js';

const OS: string =
  { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform as string] ?? process.platform;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const lastLine = (text: string) => text.trim().split('\n').at(-1) ?? '';
/** The text before the agent changed a file, for the diff view: codefree-original:/<path>. */
const ORIGINAL = 'codefree-original';

let current: Serve | undefined;

/** What works signed out (ADR-049): signing in, and the log. */
const SIGNED_OUT_COMMANDS = new Set([
  'codefree.signIn',
  'codefree.enterCode',
  'codefree.signOut',
  'codefree.showLog',
]);
const SIGNED_OUT_MESSAGES = new Set<PanelMessage['type']>(['ready', 'signIn', 'enterCode', 'signOut']);

export function activate(context: vscode.ExtensionContext): void {
  const version = String((context.extension.packageJSON as { version?: string }).version ?? '0.0.0');
  const log = vscode.window.createOutputChannel('Codefree', { log: true });
  const settings = () => vscode.workspace.getConfiguration('codefree');
  const connect = new Connect({
    secrets: context.secrets,
    editor: vscode.env.uriScheme,
    deviceName: `${vscode.env.appName} on ${OS}`,
  });
  const status: PanelStatus = { signingIn: false, cli: { state: 'unknown' }, engine: { state: 'stopped' } };
  let view: vscode.WebviewView | undefined;
  let agent: AgentController | undefined;
  let starting: Promise<AgentController | undefined> | undefined;

  const toPanel = (message: ToPanel) => void view?.webview.postMessage(message);
  const publish = () => toPanel({ type: 'status', status });
  const fail = (error: unknown) => {
    log.error(messageOf(error));
    void vscode.window.showErrorMessage(messageOf(error));
  };
  const folder = () => vscode.workspace.workspaceFolders?.[0];

  // ---------------------------------------------------------------------------------------------------------------
  // Signing in.

  async function refreshAccount() {
    try {
      const account = await connect.account();
      status.account = account ? { email: account.email } : undefined;
    } catch (error) {
      log.warn(`Account: ${messageOf(error)}`);
    }
    status.signingIn = connect.waiting;
    publish();
  }

  async function signIn() {
    const url = await connect.begin(await resolveServer(settings().get<string>('server')));
    status.signingIn = true;
    publish();
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  async function enterCode() {
    const code = await vscode.window.showInputBox({
      title: 'Sign in to Codefree',
      prompt: 'The code on the Codefree page in your browser',
      ignoreFocusOut: true,
    });
    if (!code?.trim()) return;
    await connect.finishWithCode(code);
    await refreshAccount();
    void vscode.window.showInformationMessage('Signed in to Codefree.');
  }

  async function signOut() {
    await connect.signOut();
    await refreshAccount();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The CLI and the agent.

  /** The CLI: found, or downloaded after the user agrees. */
  async function ensureCli(): Promise<string | undefined> {
    const downloaded = downloadedCli(context.globalStorageUri.fsPath, version);
    const found = await findCli({
      configured: settings().get<string>('cliPath'),
      env: process.env,
      downloaded,
    });
    if (found) {
      status.cli = { state: 'found' };
      return found;
    }
    status.cli = { state: 'missing' };
    publish();
    const target = cliTarget();
    if (!target) throw new Error(`There is no Codefree CLI for ${OS} on ${process.arch}.`);
    const choice = await vscode.window.showInformationMessage(
      `The agent needs the Codefree CLI. Download version ${version} for ${OS} from GitHub?`,
      'Download',
    );
    if (choice !== 'Download') return undefined;
    status.cli = { state: 'downloading' };
    publish();
    try {
      const path = await downloadCli({ version, target, path: downloaded });
      status.cli = { state: 'found' };
      log.info(`Downloaded the Codefree CLI to ${path}.`);
      return path;
    } catch (error) {
      status.cli = { state: 'error', detail: messageOf(error) };
      throw error;
    }
  }

  async function start(): Promise<AgentController | undefined> {
    if (agent) return agent;
    const root = folder();
    if (!root) throw new Error('Open a folder first: the agent works in it.');
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace first: the agent edits files and runs commands in it.');
    const cli = await ensureCli();
    if (!cli) {
      publish();
      return undefined;
    }
    status.engine = { state: 'starting' };
    publish();
    const serve = startServe(cli, { cwd: root.uri.fsPath });
    current = serve;
    const controller = new AgentController(serve.engine, {
      workspace: root.uri.fsPath,
      view: {
        event: (event) => toPanel({ type: 'event', event }),
        state: (state) => toPanel({ type: 'agent', state }),
      },
    });
    void serve.exited.then((code) => {
      if (current !== serve) return;
      current = undefined;
      agent = undefined;
      status.engine =
        code === 0
          ? { state: 'stopped' }
          : { state: 'error', detail: lastLine(serve.stderr()) || `exit code ${code}` };
      log.warn(`The agent stopped (exit code ${code}). ${serve.stderr()}`);
      publish();
    });
    try {
      await serve.engine.listSessions();
    } catch (error) {
      status.engine = { state: 'error', detail: lastLine(serve.stderr()) || messageOf(error) };
      publish();
      await serve.stop();
      return undefined;
    }
    status.engine = { state: 'running' };
    log.info(`The agent is running (${cli}).`);
    publish();
    agent = controller;
    return controller;
  }

  function startOnce(): Promise<AgentController | undefined> {
    starting ??= start().finally(() => {
      starting = undefined;
    });
    return starting;
  }

  /** Runs a prompt in the panel, starting the agent if it isn't running. */
  async function ask(text: string) {
    await vscode.commands.executeCommand('codefree.panel.focus');
    const controller = await startOnce();
    if (!controller) return;
    const reason = await controller.send(text);
    const changed = controller.state().changes.length;
    if (reason === 'completed' && changed > 0)
      log.info(
        `The agent changed ${changed} file${changed === 1 ? '' : 's'}; they're in the panel to review.`,
      );
  }

  async function showDiff(path: string) {
    const root = folder();
    if (!root || agent?.original(path) === undefined) return;
    const before = vscode.Uri.from({ scheme: ORIGINAL, path: `/${path}` });
    const now = vscode.Uri.joinPath(root.uri, ...path.split('/'));
    await vscode.commands.executeCommand('vscode.diff', before, now, `${path} (before the agent ↔ now)`);
  }

  /** Signed out, the editor offers only sign-in (ADR-049): anything else asks to sign in first. */
  async function signedIn(): Promise<boolean> {
    if (await connect.session()) return true;
    const choice = await vscode.window.showInformationMessage('Sign in to Codefree first.', 'Sign in');
    if (choice === 'Sign in') await signIn();
    return false;
  }

  async function onPanel(message: PanelMessage) {
    if (!SIGNED_OUT_MESSAGES.has(message.type) && !(await signedIn())) return;
    switch (message.type) {
      case 'ready':
        await refreshAccount();
        if (agent) toPanel({ type: 'agent', state: agent.state() });
        return;
      case 'signIn':
        return signIn();
      case 'enterCode':
        return enterCode();
      case 'signOut':
        return signOut();
      case 'startAgent':
        await startOnce();
        return;
      case 'send':
        return ask(message.text);
      case 'setMode':
        return (await startOnce())?.setMode(message.mode);
      case 'stop':
        return agent?.stop();
      case 'respond':
        return agent?.respond(message.permissionId, message.decision);
      case 'diff':
        return showDiff(message.path);
      case 'keep':
        await agent?.keep(message.paths);
        return;
      case 'undo':
        await agent?.undo(message.paths);
        return;
      case 'keepAll':
        await agent?.keepAll();
        return;
      case 'undoAll': {
        const answer = await vscode.window.showWarningMessage(
          'Undo all of the agent’s changes in this session?',
          { modal: true },
          'Undo all',
        );
        if (answer === 'Undo all') await agent?.undoAll();
        return;
      }
      case 'newSession':
        agent?.newSession();
        return;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // "Ask about this" and "Fix with Codefree".

  async function askAboutThis() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) throw new Error('Select some code first.');
    const question = await vscode.window.showInputBox({
      title: 'Ask Codefree about this',
      prompt: 'Your question (empty: explain the code)',
      ignoreFocusOut: true,
    });
    if (question === undefined) return;
    const { selection, document } = editor;
    await ask(
      askAboutPrompt({
        path: vscode.workspace.asRelativePath(document.uri, false),
        language: document.languageId,
        startLine: selection.start.line + 1,
        endLine: selection.end.line + 1,
        text: document.getText(selection),
        question,
      }),
    );
  }

  async function fix(
    uri: vscode.Uri,
    diagnostic: { message: string; line: number; source?: string; code?: string | number },
  ) {
    const document = await vscode.workspace.openTextDocument(uri);
    const first = Math.max(0, diagnostic.line - 3);
    const last = Math.min(document.lineCount - 1, diagnostic.line + 3);
    const text = document.getText(new vscode.Range(first, 0, last, document.lineAt(last).text.length));
    await ask(
      fixPrompt({
        path: vscode.workspace.asRelativePath(uri, false),
        language: document.languageId,
        line: diagnostic.line + 1,
        message: diagnostic.message,
        ...(diagnostic.source ? { source: diagnostic.source } : {}),
        ...(diagnostic.code !== undefined ? { code: diagnostic.code } : {}),
        text,
        startLine: first + 1,
      }),
    );
  }

  const fixActions: vscode.CodeActionProvider = {
    provideCodeActions(document, _range, ctx) {
      if (document.uri.scheme !== 'file') return [];
      return ctx.diagnostics
        .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
        .slice(0, 3)
        .map((d) => {
          const action = new vscode.CodeAction('Fix with Codefree', vscode.CodeActionKind.QuickFix);
          const code = typeof d.code === 'object' ? d.code.value : d.code;
          action.command = {
            command: 'codefree.fix',
            title: 'Fix with Codefree',
            arguments: [
              document.uri,
              { message: d.message, line: d.range.start.line, source: d.source, code },
            ],
          };
          action.diagnostics = [d];
          return action;
        });
    },
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Registration.

  // ---------------------------------------------------------------------------------------------------------------
  // Inline completions: off until the user turns them on and picks a model that fills in the middle.

  const completer = new InlineCompleter({
    call: async (params) => {
      if (!current) throw new Error('The agent is not running.');
      return current.engine.call<{ text: string }>('complete', params);
    },
    model: () => settings().get<string>('inlineCompletions.model') ?? '',
  });
  let inlineProblem = '';
  const inline: vscode.InlineCompletionItemProvider = {
    async provideInlineCompletionItems(document, position, _context, token) {
      if (!settings().get<boolean>('inlineCompletions.enabled') || document.uri.scheme !== 'file') return [];
      try {
        if (!(await startOnce())) return [];
      } catch (error) {
        // Said once, not on every keystroke.
        if (messageOf(error) !== inlineProblem) {
          inlineProblem = messageOf(error);
          log.warn(`Inline completions: ${inlineProblem}`);
        }
        return [];
      }
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      const text = await completer.complete(
        {
          path: vscode.workspace.asRelativePath(document.uri, false),
          text: document.getText(),
          offset: document.offsetAt(position),
        },
        abort.signal,
      );
      return text ? [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))] : [];
    },
  };

  // Providers, models and usage, through the CLI the agent runs on (src/settings.ts; ADR-040): what's connected here
  // is what the agent uses. The key goes to the CLI on stdin; no passphrase.
  async function connectProviderCommand() {
    const cli = await ensureCli();
    if (!cli) return;
    const other = { label: 'Another address…', description: 'any OpenAI-compatible API' };
    const pick = await vscode.window.showQuickPick(
      [
        ...PROVIDERS.filter((p) => !p.local && !p.baseUrl.includes('{')).map((p) => ({
          label: p.name,
          description: p.id,
        })),
        other,
      ],
      { placeHolder: 'Pick a provider to connect', matchOnDescription: true, ignoreFocusOut: true },
    );
    if (!pick) return;
    let address: { baseUrl: string; model: string; local: boolean } | undefined;
    if (pick === other) {
      const baseUrl = await vscode.window.showInputBox({
        prompt: 'The API address',
        placeHolder: 'https://api.example.com/v1',
        ignoreFocusOut: true,
      });
      if (!baseUrl) return;
      const model = await vscode.window.showInputBox({ prompt: 'A model it serves', ignoreFocusOut: true });
      if (!model) return;
      const where = await vscode.window.showQuickPick(
        ['On the internet', 'On this computer or network (like Ollama)'],
        {
          placeHolder: 'Where is it?',
        },
      );
      if (!where) return;
      address = { baseUrl: baseUrl.trim(), model: model.trim(), local: where !== 'On the internet' };
    }
    const key = await vscode.window.showInputBox({
      prompt: `Your ${pick.label === other.label ? '' : `${pick.label} `}API key`,
      password: true,
      ignoreFocusOut: true,
    });
    if (!key) return;
    const added = await connectProvider(
      { command: cli },
      address ? 'custom' : (pick.description as string),
      key,
      address ?? {},
    );
    void vscode.window.showInformationMessage(
      `Connected ${pick.label === other.label ? 'the address' : pick.label} with ${added.models} free models. Pick one with "Codefree: Pick a model".${added.billing_note ? ` ${added.billing_note}` : ''}`,
    );
  }

  async function pickModelCommand() {
    const cli = await ensureCli();
    if (!cli) return;
    const models = await listModels({ command: cli });
    if (models.length === 0) {
      void vscode.window.showInformationMessage('Connect a provider first: "Codefree: Connect a provider".');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      models.map((m) => ({ label: m.model, description: modelDescription(m), choice: m })),
      { placeHolder: 'Pick the model to use', matchOnDescription: true },
    );
    if (!pick) return;
    const used = await useModel({ command: cli }, pick.choice);
    void vscode.window.showInformationMessage(`Using ${used.model}, as codefree/${used.profile}.`);
  }

  /** The playground in the editor (ADR-050): a model, a prompt, and the answer with its route, time and tokens. */
  async function askModelCommand() {
    const cli = await ensureCli();
    if (!cli) return;
    const models = await listModels({ command: cli });
    const pick = await vscode.window.showQuickPick(
      [
        { label: 'codefree/coding', description: 'your mode: Auto or Manual' },
        ...models.map((m) => ({ label: m.model, description: modelDescription(m) })),
      ],
      { placeHolder: 'Ask which model?' },
    );
    if (!pick) return;
    const prompt = await vscode.window.showInputBox({ prompt: `Ask ${pick.label}`, ignoreFocusOut: true });
    if (!prompt) return;
    const answer = await askModel({ command: cli }, pick.label, prompt);
    const doc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: describeAnswer(prompt, answer),
    });
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  async function showUsageCommand() {
    const cli = await ensureCli();
    if (!cli) return;
    void vscode.window.showInformationMessage(describeUsage(await usageSummary({ command: cli })));
  }

  const commands: Record<string, (...args: never[]) => Promise<unknown>> = {
    'codefree.connectProvider': connectProviderCommand,
    'codefree.pickModel': pickModelCommand,
    'codefree.showUsage': showUsageCommand,
    'codefree.askModel': askModelCommand,
    'codefree.signIn': signIn,
    'codefree.enterCode': enterCode,
    'codefree.signOut': signOut,
    'codefree.startAgent': startOnce,
    'codefree.askAboutThis': askAboutThis,
    'codefree.fix': fix,
    'codefree.showLog': async () => log.show(),
  };
  for (const [id, run] of Object.entries(commands))
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: never[]) => {
        if (!SIGNED_OUT_COMMANDS.has(id) && !(await signedIn())) return;
        return run(...args).catch(fail);
      }),
    );

  context.subscriptions.push(
    log,
    // vscode://codefree.codefree/connect?code=&state= from the web app (doc/02-architecture.md, F6).
    vscode.window.registerUriHandler({
      handleUri: async (uri) => {
        if (uri.path !== '/connect') return;
        try {
          await connect.finishFromUri(uri.query);
          await refreshAccount();
          void vscode.window.showInformationMessage('Signed in to Codefree.');
        } catch (error) {
          fail(error);
        }
      },
    }),
    vscode.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, inline),
    vscode.workspace.registerTextDocumentContentProvider(ORIGINAL, {
      provideTextDocumentContent: (uri) => agent?.original(uri.path.slice(1)) ?? '',
    }),
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, fixActions, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
    vscode.window.registerWebviewViewProvider(
      'codefree.panel',
      {
        resolveWebviewView(webviewView) {
          view = webviewView;
          const media = vscode.Uri.joinPath(context.extensionUri, 'media');
          const { webview } = webviewView;
          webview.options = { enableScripts: true, enableForms: false, localResourceRoots: [media] };
          webview.html = panelHtml({
            cspSource: webview.cspSource,
            nonce: newNonce(),
            scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.js')).toString(),
            styleUri: webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.css')).toString(),
          });
          webview.onDidReceiveMessage((raw: unknown) => {
            const message = parsePanelMessage(raw);
            if (message) onPanel(message).catch(fail);
          });
          webviewView.onDidDispose(() => {
            view = undefined;
          });
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    { dispose: () => void current?.stop() },
  );
  void refreshAccount();
}

export async function deactivate(): Promise<void> {
  const serve = current;
  current = undefined;
  await serve?.stop();
}
