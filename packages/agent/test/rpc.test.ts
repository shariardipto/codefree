// SPDX-License-Identifier: Apache-2.0
// The engine over JSON-RPC 2.0 (`codefree serve --stdio`): the contract holds through the pipe, protocol errors are
// answered by the book, engine errors come back as AgentErrors, and sessions are kept in the engine's store.
import { describe, expect, it } from 'vitest';
import {
  AgentError,
  type AgentEvent,
  Engine,
  MemoryWorkspace,
  RpcEngine,
  type SessionInfo,
  type SessionStore,
  serveEngine,
} from '../src/index.js';
import {
  agentEngineContract,
  FakeEngine,
  pipePair,
  runPrompt,
  scriptedClient,
} from '../src/testing/index.js';

agentEngineContract('engine over JSON-RPC', async ({ files, turns }) => {
  const workspace = new Map(Object.entries(files));
  const pipe = pipePair();
  void serveEngine(new FakeEngine(turns, workspace), pipe.server);
  return {
    engine: new RpcEngine(pipe.client),
    workspace: '/workspace',
    files: async () => Object.fromEntries([...workspace].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
});

/** Sends raw lines to a served engine and collects what comes back. */
function raw() {
  const pipe = pipePair();
  const served = serveEngine(new FakeEngine([]), pipe.server);
  const replies: unknown[] = [];
  const reading = (async () => {
    for await (const line of pipe.client.messages) replies.push(JSON.parse(line));
  })();
  return {
    send: (line: string) => pipe.client.send(line),
    replies,
    async close() {
      pipe.close();
      await served;
      await reading;
    },
  };
}

describe('JSON-RPC', () => {
  it('answers malformed messages and unknown methods with the standard errors', async () => {
    const r = raw();
    r.send('not json');
    r.send('{"jsonrpc":"2.0","id":1}');
    r.send('{"jsonrpc":"2.0","id":2,"method":"format_disk"}');
    r.send('{"jsonrpc":"2.0","id":3,"method":"getSession","params":{"sessionId":7}}');
    r.send('{"jsonrpc":"2.0","method":"listSessions"}'); // a notification: no reply
    r.send('{"jsonrpc":"2.0","id":4,"method":"listSessions"}');
    await expect.poll(() => r.replies.length).toBe(5);
    expect(r.replies).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not valid JSON.' } },
      { jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Not a JSON-RPC 2.0 request.' } },
      { jsonrpc: '2.0', id: 2, error: { code: -32601, message: 'No method format_disk.' } },
      {
        jsonrpc: '2.0',
        id: 3,
        error: { code: -32602, message: 'sessionId must be a string.', data: { code: 'invalid' } },
      },
      { jsonrpc: '2.0', id: 4, result: [] },
    ]);
    await r.close();
  });

  it('returns engine errors as AgentErrors, and a busy session refuses a second prompt', async () => {
    const pipe = pipePair();
    void serveEngine(
      new FakeEngine([
        { tool_calls: [{ id: 'e1', name: 'write_file', arguments: { path: 'a', content: 'b' } }] },
      ]),
      pipe.server,
    );
    const engine = new RpcEngine(pipe.client);
    await expect(engine.cancel('nope')).rejects.toEqual(new AgentError('no_session', 'No session nope.'));
    const session = await engine.createSession({ workspace: '/w' });
    const first = engine.prompt(session.id, 'one')[Symbol.asyncIterator]();
    // Wait until it asks: the session is busy now.
    let event: AgentEvent | undefined;
    do event = (await first.next()).value;
    while (event && event.type !== 'permission');
    const second = engine.prompt(session.id, 'two')[Symbol.asyncIterator]();
    await expect(second.next()).rejects.toMatchObject({ name: 'AgentError', code: 'busy' });
    await engine.cancel(session.id);
    expect(await first.next()).toMatchObject({ value: { type: 'tool_result', ok: false } });
    expect(await first.next()).toMatchObject({ value: { type: 'done', reason: 'cancelled' } });
  });

  it('fails calls in flight when the engine goes away', async () => {
    const pipe = pipePair();
    const engine = new RpcEngine(pipe.client);
    const call = engine.listSessions();
    pipe.close();
    await expect(call).rejects.toThrow(/closed the connection/);
    await expect(engine.listSessions()).rejects.toThrow(/closed the connection/);
  });
});

describe('the session store', () => {
  it('keeps every session and event, and serves sessions this engine did not start', async () => {
    const sessions = new Map<string, SessionInfo>();
    const events = new Map<string, AgentEvent[]>();
    const store: SessionStore = {
      saveSession: async (info) => void sessions.set(info.id, { ...info }),
      addEvent: async (id, seq, event) => {
        const list = events.get(id) ?? [];
        expect(seq).toBe(list.length);
        events.set(id, [...list, event]);
      },
      listSessions: async () => [...sessions.values()],
      getSession: async (id) => {
        const info = sessions.get(id);
        return info ? { info, events: events.get(id) ?? [] } : undefined;
      },
    };
    const files = new Map([['src/a.js', 'a - b']]);
    const turns = [
      {
        tool_calls: [
          { id: 'e1', name: 'edit_file', arguments: { path: 'src/a.js', old_text: '-', new_text: '+' } },
        ],
      },
      { content: 'Done.' },
    ];
    const engine = new Engine({
      model: scriptedClient(turns),
      workspace: () => new MemoryWorkspace(files),
      store,
      defaultModel: 'codefree/mine',
    });
    const session = await engine.createSession({ workspace: '/w', mode: 'auto' });
    expect(session.model).toBe('codefree/mine');
    const live = await runPrompt({ engine, workspace: '/w', files: async () => ({}) }, session.id, 'fix');
    expect(events.get(session.id)).toEqual(live);
    expect(sessions.get(session.id)).toMatchObject({ state: 'done', mode: 'auto' });

    // Another engine (a later run of the CLI) lists and reads it from the store.
    const later = new Engine({ model: scriptedClient([]), workspace: () => new MemoryWorkspace(), store });
    expect((await later.listSessions()).map((s) => s.id)).toEqual([session.id]);
    expect(await later.getSession(session.id)).toEqual({
      info: expect.objectContaining({ id: session.id }),
      events: live,
    });
  });
});
