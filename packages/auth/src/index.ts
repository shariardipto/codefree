// SPDX-License-Identifier: Apache-2.0
// @codefree/auth: Better Auth config, device rows, permissions, IDE connect and client IP (REVIEW REQUIRED).
export {
  CLIENT_IP_HEADER,
  clientIpFromProxyHeader,
  isIpAddress,
  WORKERS_CLIENT_IP_HEADER,
  withClientIp,
} from './client-ip.js';
export {
  type Auth,
  type AuthConfig,
  CLI_CLIENT_ID,
  createAuth,
  type OAuthApp,
  tooManyDevices,
} from './config.js';
export {
  CONNECT_CODE_TTL_MS,
  type ConnectSession,
  exchangeConnect,
  normaliseConnectCode,
  pkceChallenge,
  startConnect,
} from './connect.js';
export { authenticate, type Caller } from './context.js';
export {
  activeDeviceCount,
  createDeviceRow,
  DEVICE_NAME_HEADER,
  type DeviceRow,
  describeDevice,
  deviceForSession,
  LAST_SEEN_INTERVAL_MS,
  listDevices,
  renameDevice,
  revokeDevice,
  touchDevice,
} from './devices.js';
export {
  type AuthRouteRule,
  authRouteRule,
  PERMISSIONS,
  type Permission,
  permissionsFor,
  scopesFor,
} from './permissions.js';
