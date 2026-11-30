// SPDX-License-Identifier: Apache-2.0
// @codefree/agent: the AgentEngine interface and Codefree's coding agent (doc/07-clients.md; ADR-015).
// Runtime-neutral (R6): files and commands go through a Workspace the client provides (P2-03).
export {
  type AgentEngine,
  AgentError,
  type AgentEvent,
  type AgentMode,
  type CommandRisk,
  type DoneReason,
  type PermissionDecision,
  type PermissionRequest,
  type SessionInfo,
  type SessionOptions,
  type SessionState,
  type ToolName,
} from './types.js';
