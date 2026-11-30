// SPDX-License-Identifier: Apache-2.0
// The extension's entry (doc/07-clients.md, VS Code). Only this file imports the vscode module. What it wires up is
// plain code with its own tests: sign-in (connect.ts), the CLI and `serve --stdio` (cli.ts), the panel page and its
// CSP (panel.ts) and the API address (server.ts).
import * as vscode from 'vscode';
import { cliTarget, downloadCli, downloadedCli, findCli, type Serve, startServe } from './cli.js';
import { Connect } from './connect.js';
import { newNonce, PANEL_MESSAGES, type PanelMessage, type PanelStatus, panelHtml } from './panel.js';
import { resolveServer } from './server.js';

const OS: string =
  { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform as string] ?? process.platform;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const lastLine = (text: string) => text.trim().split('\n').at(-1) ?? '';

let current: Serve | undefined;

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

  const publish = () => void view?.webview.postMessage({ type: 'status', status });
  const fail = (error: unknown) => {
    log.error(messageOf(error));
    void vscode.window.showErrorMessage(messageOf(error));
  };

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

  async function startAgent() {
    if (current) return;
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace first: the agent edits files and runs commands in it.');
    const cli = await ensureCli();
    if (!cli) return publish();
    status.engine = { state: 'starting' };
    publish();
    const serve = startServe(cli, { cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath });
    current = serve;
    void serve.exited.then((code) => {
      if (current !== serve) return;
      current = undefined;
      status.engine =
        code === 0
          ? { state: 'stopped' }
          : { state: 'error', detail: lastLine(serve.stderr()) || `exit code ${code}` };
      log.warn(`The agent stopped (exit code ${code}). ${serve.stderr()}`);
      publish();
    });
    try {
      await serve.engine.listSessions();
      status.engine = { state: 'running' };
      log.info(`The agent is running (${cli}).`);
    } catch (error) {
      status.engine = { state: 'error', detail: lastLine(serve.stderr()) || messageOf(error) };
    }
    publish();
  }

  const commands: Record<string, () => Promise<void>> = {
    'codefree.signIn': signIn,
    'codefree.enterCode': enterCode,
    'codefree.signOut': signOut,
    'codefree.startAgent': startAgent,
    'codefree.showLog': async () => log.show(),
  };
  for (const [id, run] of Object.entries(commands))
    context.subscriptions.push(vscode.commands.registerCommand(id, () => run().catch(fail)));

  const panelCommand: Record<PanelMessage['type'], string | undefined> = {
    ready: undefined,
    signIn: 'codefree.signIn',
    enterCode: 'codefree.enterCode',
    signOut: 'codefree.signOut',
    startAgent: 'codefree.startAgent',
  };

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
    vscode.window.registerWebviewViewProvider('codefree.panel', {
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
        webview.onDidReceiveMessage((message: { type?: unknown }) => {
          const type = message?.type as PanelMessage['type'];
          if (!PANEL_MESSAGES.has(type)) return;
          const command = panelCommand[type];
          if (command) void vscode.commands.executeCommand(command);
          else void refreshAccount();
        });
        webviewView.onDidDispose(() => {
          view = undefined;
        });
      },
    }),
    { dispose: () => void current?.stop() },
  );
  void refreshAccount();
}

export async function deactivate(): Promise<void> {
  const serve = current;
  current = undefined;
  await serve?.stop();
}
