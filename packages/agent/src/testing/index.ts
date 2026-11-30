// SPDX-License-Identifier: Apache-2.0
// @codefree/agent/testing: the AgentEngine contract suite, the engine with a scripted model, and a scripted
// OpenAI-compatible model to put behind the gateway or in place of it.

export { AcpError, type AcpPermission, AcpTestClient, type AcpUpdate } from './acp-client.js';
export { agentEngineContract, type ContractWorld, type MakeWorld, runPrompt } from './contract.js';
export { FakeEngine, scriptedClient } from './fake-engine.js';
export { pipePair } from './pipe.js';
export { type Script, type ScriptedTurn, scriptedModel } from './scripted-model.js';
