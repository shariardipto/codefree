// SPDX-License-Identifier: Apache-2.0
// The panel's agent (doc/07-clients.md, VS Code): the three modes, permissions answered from the panel, the review of
// each changed file, "Ask about this" and "Fix with Codefree" prompts that never carry secret files, and the panel's
// messages checked field by field.
import type { AgentEvent } from '@codefree/agent';
import { FakeEngine, type ScriptedTurn } from '@codefree/agent/testing';
import { describe, expect, it } from 'vitest';
import {
  AgentController,
  type AgentState,
  askAboutPrompt,
  fixPrompt,
  parsePanelMessage,
  permissionChoices,
  SELECTION_LIMIT,
  SecretFileError,
} from '../src/index.js';

const CART = 'export const total = (a, b) => a - b;\n';
const edit: ScriptedTurn = {
  tool_calls: [
    { id: 'e1', name: 'edit_file', arguments: { path: 'src/cart.js', old_text: 'a - b', new_text: 'a + b' } },
  ],
};
const create: ScriptedTurn = {
  tool_calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'NOTES.md', content: 'fixed\n' } }],
};

function panel(turns: ScriptedTurn[], answer: 'allow' | 'deny' = 'allow') {
  const files = new Map([['src/cart.js', CART]]);
  const events: AgentEvent[] = [];
  const states: AgentState[] = [];
  const agent: AgentController = new AgentController(new FakeEngine(turns, files), {
    workspace: '/workspace',
    view: {
      event: (event) => {
        events.push(event);
        if (event.type === 'permission') void agent.respond(event.id, answer);
      },
      state: (state) => states.push(state),
    },
  });
  return { agent, files, events, states };
}

describe('the panel’s agent', () => {
  it('runs a task, asks before the edit, and lists the changed files for review', async () => {
    const { agent, files, events, states } = panel([edit, create, { content: 'Done.' }]);
    expect(await agent.send('fix the total')).toBe('completed');
    expect(events.filter((e) => e.type === 'permission')).toHaveLength(2);
    expect(files.get('src/cart.js')).toBe(CART.replace('a - b', 'a + b'));
    expect(states.at(0)).toMatchObject({ running: true });
    expect(states.at(-1)).toEqual({
      running: false,
      mode: 'ask',
      changes: [
        { path: 'NOTES.md', change: 'created' },
        { path: 'src/cart.js', change: 'modified' },
      ],
    });
    // The diff view's left side: the text from before, or nothing for a new file.
    expect(agent.original('src/cart.js')).toBe(CART);
    expect(agent.original('NOTES.md')).toBe('');
    expect(agent.original('README.md')).toBeUndefined();

    expect(await agent.undo(['src/cart.js'])).toEqual(['src/cart.js']);
    expect(files.get('src/cart.js')).toBe(CART);
    expect(await agent.keep(['NOTES.md'])).toEqual(['NOTES.md']);
    expect(agent.state().changes).toEqual([]);
    expect(await agent.undoAll()).toEqual([]);
    expect(files.get('NOTES.md')).toBe('fixed\n');
  });

  it('edits without asking in auto mode, changes nothing in plan mode, and Undo all puts everything back', async () => {
    const auto = panel([edit, { content: 'Done.' }]);
    await auto.agent.setMode('auto');
    await auto.agent.send('fix it');
    expect(auto.events.some((e) => e.type === 'permission')).toBe(false);
    expect(await auto.agent.undoAll()).toEqual(['src/cart.js']);
    expect(auto.files.get('src/cart.js')).toBe(CART);

    const plan = panel([edit, { content: 'Step 1: change the operator.' }]);
    await plan.agent.setMode('plan');
    await plan.agent.send('how would you fix it?');
    expect(plan.files.get('src/cart.js')).toBe(CART);
    expect(plan.agent.state().changes).toEqual([]);
  });

  it('keeps one session across tasks until a new one is started, and refuses a second task while busy', async () => {
    const { agent, events } = panel([{ content: 'one' }, { content: 'two' }, { content: 'three' }]);
    const first = agent.send('first');
    await expect(agent.send('second')).rejects.toThrow(/still working/);
    await first;
    await agent.send('second');
    agent.newSession();
    await agent.send('third');
    expect(events.filter((e) => e.type === 'text').map((e) => e.type === 'text' && e.text)).toEqual([
      'one',
      'two',
      'three',
    ]);
    await expect(agent.send('   ')).rejects.toThrow(/Write a task/);
  });

  it('stops a task that waits for an answer', async () => {
    const files = new Map([['src/cart.js', CART]]);
    const events: AgentEvent[] = [];
    const agent: AgentController = new AgentController(new FakeEngine([edit], files), {
      workspace: '/workspace',
      view: {
        event: (event) => {
          events.push(event);
          if (event.type === 'permission') void agent.stop();
        },
        state: () => {},
      },
    });
    expect(await agent.send('fix it')).toBe('cancelled');
    expect(files.get('src/cart.js')).toBe(CART);
  });
});

describe('permissions in the panel', () => {
  it('offers "for this session" for edits and safe commands, never for risky ones', () => {
    expect(permissionChoices({ kind: 'edit', tool: 'edit_file', path: 'a' })).toEqual([
      'allow',
      'allow_session',
      'deny',
    ]);
    expect(
      permissionChoices({ kind: 'command', tool: 'run_command', command: 'npm test', risk: 'safe' }),
    ).toEqual(['allow', 'allow_session', 'deny']);
    expect(
      permissionChoices({ kind: 'command', tool: 'run_command', command: 'rm -rf build', risk: 'ask' }),
    ).toEqual(['allow', 'deny']);
  });
});

describe('prompts from the editor', () => {
  it('asks about a selection in a code block it can’t close early', () => {
    const prompt = askAboutPrompt({
      path: 'src/a.md',
      language: 'markdown',
      startLine: 3,
      endLine: 5,
      text: 'Some ```code``` here',
      question: 'What does this say?',
    });
    expect(prompt).toBe(
      'What does this say?\n\nThis is src/a.md, lines 3-5:\n````markdown\nSome ```code``` here\n````',
    );
    expect(
      askAboutPrompt({ path: 'a.ts', language: 'ts', startLine: 1, endLine: 1, text: 'x', question: ' ' }),
    ).toMatch(/^Explain this code\.\n\nThis is a\.ts, line 1:/);
    const long = askAboutPrompt({
      path: 'a.ts',
      language: '',
      startLine: 1,
      endLine: 9,
      text: 'x'.repeat(SELECTION_LIMIT + 5),
      question: 'q',
    });
    expect(long).toContain('… (5 more characters not shown)');
  });

  it('builds a fix prompt from a problem', () => {
    expect(
      fixPrompt({
        path: 'src/cart.js',
        language: 'javascript',
        line: 4,
        message: "Cannot find name 'totl'.",
        source: 'ts',
        code: 2304,
        text: 'const a = 1;\nreturn totl;',
        startLine: 3,
      }),
    ).toBe(
      "Fix this problem in src/cart.js at line 4: Cannot find name 'totl'. (ts 2304)\n\nThe code around it, lines 3-4:\n```javascript\nconst a = 1;\nreturn totl;\n```\n\nMake the smallest change that fixes it.",
    );
  });

  it('never sends a secret file', () => {
    for (const path of ['.env', 'config/.env.production', 'keys/server.pem', '.aws/credentials']) {
      expect(() =>
        askAboutPrompt({ path, language: '', startLine: 1, endLine: 1, text: 'SECRET=1', question: '' }),
      ).toThrow(SecretFileError);
      expect(() =>
        fixPrompt({ path, language: '', line: 1, message: 'x', text: 'SECRET=1', startLine: 1 }),
      ).toThrow(SecretFileError);
    }
  });
});

describe('panel messages', () => {
  it('accepts the messages it knows, with every field checked', () => {
    expect(parsePanelMessage({ type: 'send', text: 'fix it' })).toEqual({ type: 'send', text: 'fix it' });
    expect(parsePanelMessage({ type: 'setMode', mode: 'auto' })).toEqual({ type: 'setMode', mode: 'auto' });
    expect(parsePanelMessage({ type: 'respond', permissionId: 'perm-1', decision: 'allow_session' })).toEqual(
      {
        type: 'respond',
        permissionId: 'perm-1',
        decision: 'allow_session',
      },
    );
    expect(parsePanelMessage({ type: 'undo', paths: ['src/a.ts'] })).toEqual({
      type: 'undo',
      paths: ['src/a.ts'],
    });
    expect(parsePanelMessage({ type: 'undoAll', extra: 'ignored' })).toEqual({ type: 'undoAll' });
  });

  it('drops anything else', () => {
    for (const bad of [
      null,
      'send',
      { type: 'runShell', command: 'rm -rf /' },
      { type: 'send', text: '' },
      { type: 'send', text: 42 },
      { type: 'setMode', mode: 'yolo' },
      { type: 'respond', permissionId: 'p', decision: 'always' },
      { type: 'undo', paths: 'src/a.ts' },
      { type: 'keep', paths: [1] },
      { type: 'diff' },
    ])
      expect(parsePanelMessage(bad), JSON.stringify(bad)).toBeUndefined();
  });
});
