// SPDX-License-Identifier: Apache-2.0
// AgentEngine over ACP (doc/07-clients.md, ACP editors), with an editor fixture on the other end: sessions with the
// three modes, the engine's events as session updates, every permission the engine asks for sent to the editor (no
// "for this session" for a risky command), cancel, and embedded secret files never passed on.
import { describe, expect, it } from 'vitest';
import { ACP_PROTOCOL_VERSION, serveAcp } from '../src/index.js';
import { AcpError, AcpTestClient, FakeEngine, pipePair, type ScriptedTurn } from '../src/testing/index.js';

const CART = 'export const total = (a, b) => a - b;\n';
const edit: ScriptedTurn = {
  tool_calls: [
    { id: 'e1', name: 'edit_file', arguments: { path: 'src/cart.js', old_text: 'a - b', new_text: 'a + b' } },
  ],
};
const command = (id: string, cmd: string): ScriptedTurn => ({
  tool_calls: [{ id, name: 'run_command', arguments: { command: cmd } }],
});
const finish: ScriptedTurn = { content: 'Done.' };

async function editor(
  turns: ScriptedTurn[],
  answer?: (p: { options: Array<{ optionId: string }> }) => string,
) {
  const files = new Map([['src/cart.js', CART]]);
  const engine = new FakeEngine(turns, files);
  const pipe = pipePair();
  void serveAcp(engine, pipe.server, { name: 'codefree', version: '0.1.0' });
  const client = new AcpTestClient(pipe.client, answer);
  await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await client.request<{ sessionId: string }>('session/new', {
    cwd: '/w',
    mcpServers: [],
  });
  const say = (text: string) =>
    client.request<{ stopReason: string }>('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  return { client, engine, files, sessionId, say, close: () => pipe.close() };
}

describe('codefree over ACP', () => {
  it('initializes and opens sessions with the three modes', async () => {
    const pipe = pipePair();
    void serveAcp(new FakeEngine([]), pipe.server, { name: 'codefree', version: '0.1.0' });
    const client = new AcpTestClient(pipe.client);
    expect(
      await client.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: {} } }),
    ).toEqual({
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: false,
        promptCapabilities: { image: false, audio: false, embeddedContext: true },
      },
      authMethods: [],
      agentInfo: { name: 'codefree', version: '0.1.0' },
    });
    const session = await client.request('session/new', { cwd: '/w', mcpServers: [] });
    expect(session).toMatchObject({
      sessionId: expect.any(String),
      modes: { currentModeId: 'ask', availableModes: [{ id: 'ask' }, { id: 'auto' }, { id: 'plan' }] },
    });
    await expect(client.request('session/new', {})).rejects.toMatchObject({ code: -32602 });
    await expect(client.request('session/load', {})).rejects.toMatchObject({ code: -32601 });
    await expect(
      client.request('session/prompt', { sessionId: 'nope', prompt: [{ type: 'text', text: 'hi' }] }),
    ).rejects.toBeInstanceOf(AcpError);
  });

  it('reports tool calls and their results, and asks the editor before each edit and command', async () => {
    const { client, files, sessionId, say } = await editor([edit, command('c1', 'node --test'), finish]);
    expect(await say('fix the total')).toEqual({ stopReason: 'end_turn' });
    expect(files.get('src/cart.js')).toBe(CART.replace('a - b', 'a + b'));
    expect(client.kinds(sessionId)).toEqual([
      'tool_call',
      'tool_call_update',
      'tool_call',
      'tool_call_update',
      'agent_message_chunk',
    ]);
    const [editCall, editDone] = client.updates.map((u) => u.update);
    expect(editCall).toMatchObject({
      toolCallId: 'e1',
      title: 'Edit src/cart.js',
      kind: 'edit',
      status: 'pending',
      locations: [{ path: '/w/src/cart.js' }],
    });
    expect(editDone).toMatchObject({ toolCallId: 'e1', status: 'completed' });
    expect(client.updates.at(-1)?.update).toEqual({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Done.' },
    });
    // The edit's request shows its diff; a safe command can be allowed for the session.
    expect(client.permissions).toHaveLength(2);
    expect(JSON.stringify(client.permissions[0]?.toolCall.content)).toContain(
      '+export const total = (a, b) => a + b;',
    );
    expect(client.permissions.map((p) => p.options.map((o) => o.optionId))).toEqual([
      ['allow', 'allow_session', 'deny'],
      ['allow', 'allow_session', 'deny'],
    ]);
  });

  it('never offers "for this session" for a risky command, and a denied edit changes nothing', async () => {
    const { client, files, say } = await editor([edit, command('c2', 'rm -rf build'), finish], () => 'deny');
    expect(await say('clean up')).toEqual({ stopReason: 'end_turn' });
    expect(files.get('src/cart.js')).toBe(CART);
    expect(client.permissions.map((p) => p.options.map((o) => o.kind))).toEqual([
      ['allow_once', 'allow_always', 'reject_once'],
      ['allow_once', 'reject_once'],
    ]);
    expect(
      client.updates.filter((u) => u.update.sessionUpdate === 'tool_call_update').map((u) => u.update.status),
    ).toEqual(['failed', 'failed']);
  });

  it('switches modes: plan mode edits nothing and asks nothing', async () => {
    const { client, files, sessionId, say } = await editor([edit, finish], () => {
      throw new Error('plan mode must not ask');
    });
    expect(await client.request('session/set_mode', { sessionId, modeId: 'plan' })).toEqual({});
    expect(client.updates[0]?.update).toEqual({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'plan',
    });
    expect(await say('how would you fix it?')).toEqual({ stopReason: 'end_turn' });
    expect(files.get('src/cart.js')).toBe(CART);
    await expect(client.request('session/set_mode', { sessionId, modeId: 'yolo' })).rejects.toMatchObject({
      code: -32602,
    });
  });

  it('stops when the editor cancels a permission, or sends session/cancel', async () => {
    const cancelled = await editor([edit, finish], () => 'cancel');
    expect(await cancelled.say('fix it')).toEqual({ stopReason: 'cancelled' });
    expect(cancelled.files.get('src/cart.js')).toBe(CART);

    const stopped = await editor([edit, finish]);
    stopped.client.onPermission(async () => {
      stopped.client.notify('session/cancel', { sessionId: stopped.sessionId });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return 'allow';
    });
    expect(await stopped.say('fix it')).toEqual({ stopReason: 'cancelled' });
  });

  it('passes embedded files on, but never one that holds secrets', async () => {
    const { engine, sessionId, client } = await editor([finish]);
    await client.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: 'Why does this fail?' },
        { type: 'resource', resource: { uri: 'file:///w/src/cart.js', text: CART } },
        { type: 'resource', resource: { uri: 'file:///w/.env', text: 'API_KEY=hunter2' } },
        { type: 'resource_link', uri: 'file:///w/test/cart.test.js', name: 'cart.test.js' },
      ],
    });
    const asked = (await engine.getSession(sessionId))?.events.find((e) => e.type === 'user');
    const text = asked?.type === 'user' ? asked.text : '';
    expect(text).toContain('Why does this fail?');
    expect(text).toContain(`/w/src/cart.js:\n\`\`\`\n${CART}\n\`\`\``);
    expect(text).toContain('(/w/.env holds secrets, so it wasn’t sent.)');
    expect(text).toContain('(See /w/test/cart.test.js.)');
    expect(text).not.toContain('hunter2');
  });
});
