// SPDX-License-Identifier: Apache-2.0
// @codefree/gateway-core/server: the local gateway's HTTP handler and its guards (REVIEW REQUIRED).
export { errorResponse, GatewayError, type GatewayErrorType } from './errors.js';
export { checkOrigin, hostAllowed, loopbackHosts, type OriginCheck, pairingCors } from './guards.js';
export {
  createGateway,
  estimateInputTokens,
  type GatewayOptions,
  KEEP_ALIVE_MS,
  type LocalControl,
  type Resolution,
  ROUTE_HEADER,
  type RouteResolver,
  type Upstream,
  type UsageEntry,
  type UsageSink,
} from './handler.js';
export {
  DESKTOP_ORIGIN,
  MAX_PENDING,
  MemoryPairing,
  PAIR_TTL_MS,
  type Pairing,
  type PairPoll,
  type PairRequest,
  pairableOrigin,
} from './pairing.js';
export {
  checkToolToken,
  GATEWAY_SCOPE,
  generateToolToken,
  hashToken,
  MCP_SCOPE,
  sameSecret,
  TOKEN_PREFIX,
  type TokenCheck,
  type TokenStore,
  type ToolToken,
  tokenFromHeaders,
} from './tokens.js';
export {
  type AddressClass,
  assertUrlAllowed,
  classifyAddress,
  type ResolveHost,
  UrlBlockedError,
} from './url-guard.js';
