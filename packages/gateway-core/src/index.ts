// SPDX-License-Identifier: Apache-2.0
// @codefree/gateway-core: routing, route health and tool-call recovery (doc/04-gateway.md). Runtime-neutral.
export { contextNeeded, INPUT_ESTIMATE_MARGIN, parseTokenCount } from './context.js';
export {
  FAILURE_POLICY,
  type FailurePolicy,
  type HealthSnapshot,
  type HealthStore,
  type HealthView,
  type Latency,
  MemoryHealthStore,
  type Outcomes,
  type RouteRef,
  routeKey,
  type SuccessSample,
  type Usage,
} from './health.js';
export {
  handleMcp,
  MCP_PROTOCOL_VERSIONS,
  type McpCallResult,
  McpClient,
  McpClientError,
  type McpHub,
  type McpPipe,
  type McpSource,
  type McpTool,
} from './mcp.js';
export {
  type Alias,
  type Connection,
  createResolver,
  type ModelFacts,
  matchAlias,
  modelIds,
  PROFILE_PREFIX,
  type Profile,
  type ProfileFilters,
  type ResolverData,
  resolveName,
} from './profiles.js';
export {
  type AttemptLog,
  type AttemptResult,
  type Classified,
  classifyError,
  DEFAULT_MAX_ATTEMPTS,
  describeGaps,
  type Exclusion,
  type ExclusionReason,
  MAX_ATTEMPTS_LIMIT,
  NoRouteError,
  planRoute,
  type Route,
  RouteFailedError,
  type RoutePlan,
  type RoutePolicy,
  type RouteRequest,
  type RouteSuccess,
  type RunOptions,
  routeRequest,
  runRoute,
} from './router.js';
export {
  type Limits,
  type Random,
  STRATEGY_WEIGHTS,
  type Strategy,
  type StrategyName,
  sampleBeta,
  type Weights,
  weightsFor,
} from './strategy.js';
export { type RecoveredToolCall, type Recovery, recoverToolCalls, splitStreamText } from './tool-text.js';
