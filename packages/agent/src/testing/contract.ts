// SPDX-License-Identifier: Apache-2.0
// The AgentEngine contract (doc/07-clients.md; Gate C3): what every engine must do, whatever drives it — the
// engine with a scripted model, the engine over the gateway's HTTP API, and the CLI's `serve --stdio` bridge (P2-05).
// Engines are given scripted model turns and a workspace of files, so the suite is deterministic and needs no model.
import { describe, expect, it } from 'vitest';
import type { AgentEngine, AgentEvent, AgentMode, PermissionDecision, PermissionRequest } from '../types.js';
import type { ScriptedTurn } from './scripted-model.js';

export interface ContractWorld {
  engine: AgentEngine;
  /** The workspace root to pass to createSession. */
  workspace: string;
  /** The workspace's files now, by relative path. */
  files(): Promise<Record<string, string>>;
}

export type MakeWorld = (setup: {
  files: Record<string, string>;
  turns: ScriptedTurn[];
}) => Promise<ContractWorld>;

/** Runs one prompt, answering each permission with `answer`, and returns every event. */
export async function runPrompt(
  world: ContractWorld,
  sessionId: string,
  text: string,
  answer: (request: PermissionRequest) => PermissionDecision | 'cancel' = () => 'allow',
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of world.engine.prompt(sessionId, text)) {
    events.push(event);
    if (event.type === 'permission') {
      const decision = answer(event.request);
      if (decision === 'cancel') await world.engine.cancel(sessionId);
      else await world.engine.respond(sessionId, event.id, decision);
    }
  }
  return events;
}

const CART = 'export const total = (a, b) => a - b;\n';
const edit = (id: string, path = 'src/cart.js'): ScriptedTurn => ({
  tool_calls: [{ id, name: 'edit_file', arguments: { path, old_text: 'a - b', new_text: 'a + b' } }],
});
const command = (id: string, cmd: string): ScriptedTurn => ({
  tool_calls: [{ id, name: 'run_command', arguments: { command: cmd } }],
});
const finish: ScriptedTurn = { content: 'Done.' };
/** Event types in order. Usage events are informational and may come anywhere, so they're left out. */
const types = (events: AgentEvent[]) => events.filter((e) => e.type !== 'usage').map((e) => e.type);

export function agentEngineContract(name: string, makeWorld: MakeWorld): void {
  describe(`AgentEngine contract: ${name}`, () => {
    async function start(
      turns: ScriptedTurn[],
      mode: AgentMode = 'ask',
      files: Record<string, string> = { 'src/cart.js': CART },
    ) {
      const world = await makeWorld({ files, turns });
      const session = await world.engine.createSession({
        workspace: world.workspace,
        mode,
        title: 'contract',
      });
      return { world, session };
    }

    it('creates, lists and keeps sessions with their events', async () => {
      const { world, session } = await start([finish]);
      expect(session).toMatchObject({ title: 'contract', mode: 'ask', state: 'idle' });
      expect((await world.engine.listSessions()).map((s) => s.id)).toContain(session.id);
      const events = await runPrompt(world, session.id, 'hello');
      expect(types(events)).toEqual(['user', 'text', 'done']);
      const stored = await world.engine.getSession(session.id);
      expect(stored?.info.state).toBe('done');
      expect(types(stored?.events ?? [])).toEqual(['user', 'text', 'done']);
      expect(await world.engine.getSession('no-such-session')).toBeUndefined();
    });

    it('ends every prompt with exactly one done, after a result for every tool call', async () => {
      const read: ScriptedTurn = {
        tool_calls: [{ id: 'r1', name: 'read_file', arguments: { path: 'src/cart.js' } }],
      };
      const { world, session } = await start([read, finish]);
      const events = await runPrompt(world, session.id, 'read it');
      expect(events.filter((e) => e.type === 'done')).toEqual([{ type: 'done', reason: 'completed' }]);
      expect(events.at(-1)?.type).toBe('done');
      const call = events.findIndex((e) => e.type === 'tool_call');
      const result = events.findIndex((e) => e.type === 'tool_result');
      expect(call).toBeGreaterThan(-1);
      expect(result).toBeGreaterThan(call);
      expect(events[result]).toMatchObject({ id: 'r1', ok: true, output: CART });
    });

    it('asks before each edit in ask mode, and a denied edit changes nothing', async () => {
      const { world, session } = await start([edit('e1'), finish]);
      const asked: PermissionRequest[] = [];
      const events = await runPrompt(world, session.id, 'fix it', (request) => {
        asked.push(request);
        return 'deny';
      });
      expect(asked).toEqual([
        expect.objectContaining({ kind: 'edit', tool: 'edit_file', path: 'src/cart.js' }),
      ]);
      expect(asked[0]?.diff).toContain('+export const total = (a, b) => a + b;');
      expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ ok: false });
      expect(events.some((e) => e.type === 'file_changed')).toBe(false);
      expect((await world.files())['src/cart.js']).toBe(CART);
    });

    it('applies an allowed edit, and allow_session stops the asking for later edits', async () => {
      const second: ScriptedTurn = {
        tool_calls: [{ id: 'e2', name: 'write_file', arguments: { path: 'NOTES.md', content: 'fixed\n' } }],
      };
      const { world, session } = await start([edit('e1'), second, finish]);
      let asks = 0;
      const events = await runPrompt(world, session.id, 'fix it', () => {
        asks++;
        return 'allow_session';
      });
      expect(asks).toBe(1);
      expect(events.filter((e) => e.type === 'file_changed')).toEqual([
        { type: 'file_changed', path: 'src/cart.js', change: 'modified' },
        { type: 'file_changed', path: 'NOTES.md', change: 'created' },
      ]);
      expect(await world.files()).toMatchObject({
        'src/cart.js': CART.replace('a - b', 'a + b'),
        'NOTES.md': 'fixed\n',
      });
    });

    it('edits without asking in auto mode, but risky commands still ask and some are never run', async () => {
      const { world, session } = await start(
        [
          edit('e1'),
          command('c1', 'node --test'),
          command('c2', 'rm -rf build'),
          command('c3', 'sudo reboot'),
          finish,
        ],
        'auto',
      );
      const asked: PermissionRequest[] = [];
      const events = await runPrompt(world, session.id, 'fix and test', (request) => {
        asked.push(request);
        return 'allow';
      });
      expect(asked).toEqual([
        expect.objectContaining({ kind: 'command', command: 'rm -rf build', risk: 'ask' }),
      ]);
      const results = Object.fromEntries(
        events.flatMap((e) => (e.type === 'tool_result' ? [[e.id, e.ok]] : [])),
      );
      expect(results).toEqual({ e1: true, c1: true, c2: true, c3: false });
    });

    it('changes nothing in plan mode', async () => {
      const { world, session } = await start([edit('e1'), command('c1', 'node --test'), finish], 'plan');
      const events = await runPrompt(world, session.id, 'plan it', () => {
        throw new Error('plan mode must not ask');
      });
      expect(
        events.filter((e) => e.type === 'tool_result').every((e) => e.type === 'tool_result' && !e.ok),
      ).toBe(true);
      expect(events.some((e) => e.type === 'file_changed')).toBe(false);
      expect((await world.files())['src/cart.js']).toBe(CART);
    });

    it('cancels while waiting for a permission, ending with done (cancelled)', async () => {
      const { world, session } = await start([edit('e1'), finish]);
      const events = await runPrompt(world, session.id, 'fix it', () => 'cancel');
      expect(events.at(-1)).toEqual({ type: 'done', reason: 'cancelled' });
      expect((await world.files())['src/cart.js']).toBe(CART);
    });

    it('undoes every change of the session, byte for byte, including new files', async () => {
      const create: ScriptedTurn = {
        tool_calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'src/new.js', content: 'new\n' } }],
      };
      const { world, session } = await start([edit('e1'), edit('e2'), create, finish], 'auto');
      // The second edit can't apply (the text is gone): it fails without touching the file.
      const events = await runPrompt(world, session.id, 'fix it');
      expect(
        events.filter((e) => e.type === 'tool_result').map((e) => e.type === 'tool_result' && e.ok),
      ).toEqual([true, false, true]);
      expect(await world.engine.undoAll(session.id)).toEqual({ restored: ['src/cart.js', 'src/new.js'] });
      expect(await world.files()).toEqual({ 'src/cart.js': CART });
    });

    it('reviews each file: lists changes with their text from before, keeps some and undoes others', async () => {
      const create: ScriptedTurn = {
        tool_calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'src/new.js', content: 'new\n' } }],
      };
      const read: ScriptedTurn = {
        tool_calls: [{ id: 'r1', name: 'read_file', arguments: { path: 'README.md' } }],
      };
      const { world, session } = await start([read, edit('e1'), create, finish], 'auto', {
        'src/cart.js': CART,
        'README.md': 'readme\n',
      });
      await runPrompt(world, session.id, 'fix it');
      expect(await world.engine.changes(session.id)).toEqual([
        { path: 'src/cart.js', change: 'modified', before: CART },
        { path: 'src/new.js', change: 'created' },
      ]);
      expect(await world.engine.keepFiles(session.id, ['src/new.js', 'README.md'])).toEqual({
        kept: ['src/new.js'],
      });
      expect(await world.engine.undoFiles(session.id, ['src/cart.js'])).toEqual({
        restored: ['src/cart.js'],
      });
      expect(await world.engine.changes(session.id)).toEqual([]);
      expect(await world.engine.undoAll(session.id)).toEqual({ restored: [] });
      expect(await world.files()).toEqual({
        'README.md': 'readme\n',
        'src/cart.js': CART,
        'src/new.js': 'new\n',
      });
    });

    it('refuses to undo or keep files while a prompt runs', async () => {
      const { world, session } = await start([edit('e1'), finish]);
      const events: AgentEvent[] = [];
      for await (const event of world.engine.prompt(session.id, 'fix it')) {
        events.push(event);
        if (event.type !== 'permission') continue;
        await expect(world.engine.undoAll(session.id)).rejects.toMatchObject({ code: 'busy' });
        await expect(world.engine.keepFiles(session.id, ['src/cart.js'])).rejects.toMatchObject({
          code: 'busy',
        });
        await world.engine.respond(session.id, event.id, 'allow');
      }
      expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
      expect(await world.engine.undoAll(session.id)).toEqual({ restored: ['src/cart.js'] });
    });

    it('switches modes within a session', async () => {
      const { world, session } = await start([edit('e1'), finish], 'plan');
      await world.engine.setMode(session.id, 'auto');
      expect((await world.engine.getSession(session.id))?.info.mode).toBe('auto');
      await runPrompt(world, session.id, 'fix it');
      expect((await world.files())['src/cart.js']).toBe(CART.replace('a - b', 'a + b'));
    });
  });
}
