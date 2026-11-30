# @codefree/agent

The AgentEngine interface and Codefree's coding agent (doc/07-clients.md, ADR-015).

- `src/types.ts`: sessions, prompts, the event stream, permissions and modes.
- `@codefree/agent/testing`: `agentEngineContract(name, makeWorld)`, the suite every engine and bridge must pass,
  and `FakeEngine`, a reference engine that plays scripted model turns over an in-memory workspace.

The real engine (P2-04) calls the local gateway only, and reaches files and commands through a Workspace the client
provides (P2-03), so this package stays runtime-neutral.
