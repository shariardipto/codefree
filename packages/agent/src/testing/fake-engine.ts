// SPDX-License-Identifier: Apache-2.0
// The engine with scripted model turns in place of the gateway: the real loop and rules (engine.ts, tools.ts) over
// any Workspace, with no HTTP and no model. Clients can be tested with it before a model is involved. After the
// script's last turn it answers "Done.".
import { Engine } from '../engine.js';
import type { ModelClient } from '../model.js';
import { MemoryWorkspace, type Workspace } from '../workspace.js';
import type { ScriptedTurn } from './scripted-model.js';

/** A ModelClient that plays `turns` in order, across every session of the engine. */
export function scriptedClient(turns: readonly ScriptedTurn[]): ModelClient {
  let next = 0;
  return async () => {
    const turn = turns[next++] ?? { content: 'Done.' };
    return {
      text: turn.content ?? '',
      toolCalls: (turn.tool_calls ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        arguments: JSON.stringify(c.arguments),
      })),
    };
  };
}

export class FakeEngine extends Engine {
  /** `files` (a Map) makes a MemoryWorkspace over it; or pass any Workspace. */
  constructor(
    turns: readonly ScriptedTurn[],
    files: Map<string, string> | Workspace = new Map(),
    now: () => number = Date.now,
  ) {
    const workspace = files instanceof Map ? new MemoryWorkspace(files) : files;
    let ids = 0;
    super({ model: scriptedClient(turns), workspace: () => workspace, now, newId: () => `session-${++ids}` });
  }
}
