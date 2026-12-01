// SPDX-License-Identifier: Apache-2.0
// @codefree/desktop: the Electron app (doc/07-clients.md, desktop). The main process is src/main.ts; these are its
// parts that run without Electron, for tests and tools.
export { CliBridge } from './bridge.js';
export { appHandler, securityHeaders } from './protocol.js';
export {
  ALLOWED_PERMISSIONS,
  APP_HOST,
  APP_ORIGIN,
  APP_SCHEME,
  appSettings,
  DEVELOPMENT_SETTINGS,
  externalUrl,
  isAppUrl,
  webPreferences,
} from './security.js';
export {
  type Cli,
  type CliResult,
  cliVersion,
  type DesktopStatus,
  findCli,
  runCli,
  type SignInStart,
  startSignIn,
} from './sidecar.js';
export {
  DEFAULT_GATEWAY_PORT,
  type GatewayState,
  gatewayPort,
  gatewayRunning,
  statsLines,
  type TrayActions,
  type TrayStats,
  trayMenu,
} from './tray.js';
