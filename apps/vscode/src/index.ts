// SPDX-License-Identifier: Apache-2.0
// @codefree/vscode: the VS Code extension (doc/07-clients.md). src/extension.ts is the entry the build bundles; these
// are the parts that run without VS Code, for tests.
export { AgentController, type AgentState, type AgentView } from './agent.js';
export { CliError, cliTarget, downloadCli, downloadedCli, findCli, type Serve, startServe } from './cli.js';
export {
  type Account,
  Connect,
  ConnectError,
  type EditorSession,
  PENDING_TTL_MS,
  SESSION_KEY,
  type SecretStore,
  s256,
} from './connect.js';
export {
  AFTER_CHARS,
  BEFORE_CHARS,
  type CompleteCall,
  DEBOUNCE_MS,
  InlineCompleter,
  trimOverlap,
} from './inline.js';
export {
  decisionLabel,
  MODES,
  newNonce,
  type PanelMessage,
  type PanelStatus,
  panelCsp,
  panelHtml,
  parsePanelMessage,
  permissionChoices,
  type ToPanel,
} from './panel.js';
export { askAboutPrompt, fixPrompt, SELECTION_LIMIT, SecretFileError } from './prompts.js';
export { resolveServer } from './server.js';
export {
  type Answer,
  askModel,
  type CliCommand,
  CliCommandError,
  connectProvider,
  describeAnswer,
  describeUsage,
  listModels,
  type ModelChoice,
  runJson,
  type UsageSummary,
  usageSummary,
  useModel,
} from './settings.js';
