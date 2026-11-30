// SPDX-License-Identifier: Apache-2.0
// The agent loop on disk (doc/07-clients.md): the engine, the gateway's Chat API played by the Gate C fixture model,
// and the disk workspace make the sample repo's failing test pass. Undo all puts the repo back.
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine, gatewayModel } from '@codefree/agent';
import { runPrompt, type Script, scriptedModel } from '@codefree/agent/testing';
import { afterAll, expect, it } from 'vitest';
import { openWorkspace } from '../src/agent/workspace.js';

const GATE_C = fileURLToPath(new URL('../../../e2e/gate-c/', import.meta.url));
const script = JSON.parse(readFileSync(join(GATE_C, 'fixtures/fix-cart.json'), 'utf8')) as Script;

const root = mkdtempSync(join(tmpdir(), 'codefree-loop-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it('makes the sample repo’s failing test pass, and undo all puts it back', async () => {
  cpSync(join(GATE_C, 'sample-repo'), root, { recursive: true });
  const workspace = await openWorkspace(root);
  const original = readFileSync(join(root, 'src/cart.js'));
  expect((await workspace.exec('node --test', { timeoutMs: 60_000 })).code).not.toBe(0);

  const model = scriptedModel(script);
  const engine = new Engine({
    model: gatewayModel({ baseUrl: 'http://127.0.0.1:4141', token: 'cfk_test', fetch: model.fetch }),
    workspace: openWorkspace,
  });
  const session = await engine.createSession({ workspace: root, mode: 'auto', model: script.model });
  const events = await runPrompt(
    { engine, workspace: root, files: async () => ({}) },
    session.id,
    script.task,
  );

  const results = events.flatMap((e) => (e.type === 'tool_result' ? [e] : []));
  expect(results.map((r) => r.ok)).toEqual([true, true, true]);
  expect(results.at(-1)?.output).toMatch(/\(exit code 0\)$/);
  expect(events.filter((e) => e.type === 'file_changed')).toEqual([
    { type: 'file_changed', path: 'src/cart.js', change: 'modified' },
  ]);
  expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
  expect(model.turnsPlayed()).toBe(script.turns.length);
  expect((await workspace.exec('node --test', { timeoutMs: 60_000 })).code).toBe(0);

  expect(await engine.undoAll(session.id)).toEqual({ restored: ['src/cart.js'] });
  expect(readFileSync(join(root, 'src/cart.js'))).toEqual(original);
}, 120_000);
