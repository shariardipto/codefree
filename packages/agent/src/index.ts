// SPDX-License-Identifier: Apache-2.0
// @codefree/agent: the AgentEngine interface and Codefree's coding agent (doc/07-clients.md; ADR-015).
// Runtime-neutral (R6): files and commands go through a Workspace the client provides (P2-03).

export { ACP_MODES, ACP_PROTOCOL_VERSION, permissionOptions, promptText, serveAcp } from './acp.js';
export {
  CONTEXT_CHARS,
  Engine,
  type EngineOptions,
  MAX_TURNS,
  type SessionStore,
  systemPrompt,
} from './engine.js';
export {
  type ChatMessage,
  type ChatToolCall,
  gatewayModel,
  type ModelClient,
  ModelError,
  type ModelReply,
  type ModelRequest,
  type ToolSpec,
} from './model.js';
export { type ExtraMethods, type MessagePipe, RpcEngine, readLines, serveEngine } from './rpc.js';
export { commandRisk, isSecretFile, PathError, workspacePath } from './safety.js';
export {
  type Allowances,
  COMMAND_TIMEOUT_MS,
  type Gate,
  gate,
  OUTPUT_LIMIT,
  previewChange,
  READ_LIMIT,
  runTool,
  TOOL_DEFINITIONS,
  type ToolResult,
  UndoJournal,
  unifiedDiff,
} from './tools.js';
export {
  type AgentEngine,
  AgentError,
  type AgentEvent,
  type AgentMode,
  type CommandRisk,
  type DoneReason,
  type FileChange,
  type PermissionDecision,
  type PermissionRequest,
  type SessionInfo,
  type SessionOptions,
  type SessionState,
  type ToolName,
} from './types.js';
export { type ExecResult, MemoryWorkspace, type Workspace } from './workspace.js';
