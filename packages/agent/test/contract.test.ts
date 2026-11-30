// SPDX-License-Identifier: Apache-2.0
// The contract against the reference fake engine (an in-memory workspace).
import { agentEngineContract, FakeEngine } from '../src/testing/index.js';

agentEngineContract('fake engine', async ({ files, turns }) => {
  const workspace = new Map(Object.entries(files));
  return {
    engine: new FakeEngine(turns, workspace),
    workspace: '/workspace',
    files: async () => Object.fromEntries([...workspace].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
});
