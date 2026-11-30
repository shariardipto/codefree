// SPDX-License-Identifier: Apache-2.0
// The engine (doc/07-clients.md): it passes the contract over the gateway's HTTP API, speaks OpenAI Chat with tools
// to the local gateway only, falls back to text actions when no route has tool calling, keeps the history within its
// budget, and ends with the right done on cancel, failure and too many turns.
import { describe, expect, it } from 'vitest';
import {
  type AgentEvent,
  type ChatMessage,
  Engine,
  type ExecResult,
  gatewayModel,
  MemoryWorkspace,
  type ModelClient,
  ModelError,
  type ModelRequest,
} from '../src/index.js';
import { agentEngineContract, runPrompt, scriptedModel } from '../src/testing/index.js';

const GATEWAY = 'http://127.0.0.1:4141';

agentEngineContract('engine over the gateway API', async ({ files, turns }) => {
  const workspace = new MemoryWorkspace(new Map(Object.entries(files)));
  const model = scriptedModel({ task: 'contract', model: 'scripted', turns });
  return {
    engine: new Engine({
      model: gatewayModel({ baseUrl: GATEWAY, token: 'cfk_test', fetch: model.fetch }),
      workspace: () => workspace,
    }),
    workspace: workspace.root,
    files: async () => Object.fromEntries([...workspace.files].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
});

/** A ModelClient that records what it was sent; `call` counts from 1. */
function world(
  reply: (request: ModelRequest, call: number, signal?: AbortSignal) => ReturnType<ModelClient>,
) {
  const requests: ModelRequest[] = [];
  const model: ModelClient = (request, signal) => {
    requests.push(structuredClone(request));
    return reply(request, requests.length, signal);
  };
  return { requests, model };
}

const read = (id: string, path: string) => ({
  text: '',
  toolCalls: [{ id, name: 'read_file', arguments: JSON.stringify({ path }) }],
});
const done = { text: 'Done.', toolCalls: [] };

describe('the engine', () => {
  it('sends OpenAI Chat with tools and the local token to the gateway, and answers every tool call', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const model = scriptedModel({
      task: 't',
      model: 'scripted',
      turns: [
        { tool_calls: [{ id: 'r1', name: 'read_file', arguments: { path: 'a.txt' } }] },
        { content: 'Done.' },
      ],
    });
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      seen.push({ url: request.url, auth: request.headers.get('authorization') });
      return model.fetch(request);
    }) as typeof fetch;
    const engine = new Engine({
      model: gatewayModel({ baseUrl: `${GATEWAY}/`, token: 'cfk_secret', fetch: fetchFn }),
      workspace: () => new MemoryWorkspace(new Map([['a.txt', 'hello']])),
    });
    const session = await engine.createSession({ workspace: '/w', mode: 'ask' });
    const events = await runPrompt(
      { engine, workspace: '/w', files: async () => ({}) },
      session.id,
      'read a.txt',
    );
    expect(seen).toEqual([
      { url: `${GATEWAY}/v1/chat/completions`, auth: 'Bearer cfk_secret' },
      { url: `${GATEWAY}/v1/chat/completions`, auth: 'Bearer cfk_secret' },
    ]);
    const [first, second] = model.requests.map((r) => r.body);
    expect(first).toMatchObject({ model: 'codefree/coding', stream: false });
    const tools = (first?.tools ?? []) as Array<{ type: string; function: { name: string } }>;
    expect(tools.map((t) => t.function.name)).toEqual([
      'read_file',
      'list_files',
      'search',
      'edit_file',
      'write_file',
      'run_command',
    ]);
    const messages = second?.messages as ChatMessage[];
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(messages[2]).toMatchObject({ tool_calls: [{ id: 'r1', function: { name: 'read_file' } }] });
    expect(messages[3]).toEqual({ role: 'tool', tool_call_id: 'r1', content: 'hello' });
    expect(events.find((e) => e.type === 'usage')).toEqual({
      type: 'usage',
      inputTokens: 100,
      outputTokens: 20,
    });
  });

  it('talks only to a gateway on this machine', () => {
    for (const baseUrl of [
      'https://api.example.com',
      'http://192.168.1.5:4141',
      'http://127.0.0.1.example.com',
    ])
      expect(() => gatewayModel({ baseUrl, token: 't' }), baseUrl).toThrow(/only to the local gateway/);
    for (const baseUrl of ['http://127.0.0.1:4141', 'http://localhost:4141', 'http://[::1]:4141'])
      expect(() => gatewayModel({ baseUrl, token: 't' }), baseUrl).not.toThrow();
  });

  it('offers only the read tools in plan mode', async () => {
    const { requests, model } = world(async () => done);
    const engine = new Engine({ model, workspace: () => new MemoryWorkspace() });
    const session = await engine.createSession({ workspace: '/w', mode: 'plan' });
    await runPrompt({ engine, workspace: '/w', files: async () => ({}) }, session.id, 'plan');
    expect(requests[0]?.tools?.map((t) => t.name)).toEqual(['read_file', 'list_files', 'search']);
    expect(requests[0]?.messages[0]?.content).toContain('Plan mode');
  });

  it('falls back to text actions when no route has tool calling', async () => {
    const { requests, model } = world(async (request, call) => {
      if (request.tools) throw new ModelError('No route fits this request: 1 lacks tool calling.', 400);
      return call === 2
        ? {
            text: 'Reading it.\n<tool_call>{"name": "read_file", "arguments": {"path": "a.txt"}}</tool_call>',
            toolCalls: [],
          }
        : done;
    });
    const workspace = new MemoryWorkspace(new Map([['a.txt', 'hello']]));
    const engine = new Engine({ model, workspace: () => workspace });
    const session = await engine.createSession({ workspace: '/w', mode: 'ask' });
    const events = await runPrompt(
      { engine, workspace: '/w', files: async () => ({}) },
      session.id,
      'read a.txt',
    );
    expect(events.filter((e) => e.type !== 'user')).toEqual([
      { type: 'text', text: 'Reading it.' },
      { type: 'tool_call', id: expect.any(String), name: 'read_file', input: { path: 'a.txt' } },
      { type: 'tool_result', id: expect.any(String), ok: true, output: 'hello' },
      { type: 'text', text: 'Done.' },
      { type: 'done', reason: 'completed' },
    ]);
    // The first request (with tools) was refused; the rest describe the tools in the system prompt instead.
    expect(requests.map((r) => Boolean(r.tools))).toEqual([true, false, false]);
    const last = requests[2]?.messages ?? [];
    expect(last[0]?.content).toContain('<tool_call>{"name": "read_file"');
    expect(last.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(last[3]?.content).toMatch(
      /^<tool_result id="[^"]+" name="read_file" ok="true">\nhello\n<\/tool_result>$/,
    );
  });

  it('trims the oldest tool outputs when the history outgrows its budget', async () => {
    const big = (n: number) => String(n).repeat(1500);
    const files = { 'a.txt': big(1), 'b.txt': big(2), 'c.txt': big(3), 'd.txt': big(4) };
    const paths = Object.keys(files);
    const { requests, model } = world(async (_request, call) => {
      const path = paths[call - 1];
      return path ? read(`r${call}`, path) : done;
    });
    const engine = new Engine({
      model,
      workspace: () => new MemoryWorkspace(new Map(Object.entries(files))),
      contextChars: 2_000,
    });
    const session = await engine.createSession({ workspace: '/w', mode: 'auto' });
    await runPrompt({ engine, workspace: '/w', files: async () => ({}) }, session.id, 'read them all');
    const outputs = (requests.at(-1)?.messages ?? []).filter((m) => m.role === 'tool').map((m) => m.content);
    expect(outputs).toEqual([
      expect.stringMatching(/^\[Trimmed/),
      expect.stringMatching(/^\[Trimmed/),
      big(3),
      big(4),
    ]);
  });

  it('reports bad calls to the model and carries on', async () => {
    const { requests, model } = world(async (_request, call) =>
      call === 1
        ? {
            text: '',
            toolCalls: [
              { id: 'x1', name: 'shell', arguments: '{"cmd":"ls"}' },
              { id: 'x2', name: 'read_file', arguments: '{not json' },
            ],
          }
        : done,
    );
    const engine = new Engine({ model, workspace: () => new MemoryWorkspace() });
    const session = await engine.createSession({ workspace: '/w' });
    const events = await runPrompt({ engine, workspace: '/w', files: async () => ({}) }, session.id, 'go');
    expect(events.filter((e) => e.type === 'tool_result')).toEqual([
      expect.objectContaining({
        id: 'x1',
        ok: false,
        output: expect.stringMatching(/^There is no tool shell/),
      }),
      expect.objectContaining({ id: 'x2', ok: false, output: 'The arguments were not valid JSON.' }),
    ]);
    expect(requests[1]?.messages.filter((m) => m.role === 'tool')).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
  });

  it('ends with done (failed) and the gateway error, or done (max_turns)', async () => {
    const failing = world(async () => {
      throw new ModelError('Every route is rate-limited right now.', 429);
    });
    let engine = new Engine({ model: failing.model, workspace: () => new MemoryWorkspace() });
    let session = await engine.createSession({ workspace: '/w' });
    let events = await runPrompt({ engine, workspace: '/w', files: async () => ({}) }, session.id, 'go');
    expect(events.at(-1)).toEqual({
      type: 'done',
      reason: 'failed',
      error: 'Every route is rate-limited right now.',
    });

    const looping = world(async (_r, call) => ({
      text: '',
      toolCalls: [{ id: `l${call}`, name: 'list_files', arguments: '{}' }],
    }));
    engine = new Engine({ model: looping.model, workspace: () => new MemoryWorkspace(), maxTurns: 3 });
    session = await engine.createSession({ workspace: '/w' });
    events = await runPrompt({ engine, workspace: '/w', files: async () => ({}) }, session.id, 'go');
    expect(events.filter((e) => e.type === 'tool_result')).toHaveLength(3);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'max_turns' });
  });

  it('cancels a model call and a running command', async () => {
    const hanging: ModelClient = (_request, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    let engine = new Engine({ model: hanging, workspace: () => new MemoryWorkspace() });
    let session = await engine.createSession({ workspace: '/w' });
    let it = engine.prompt(session.id, 'go')[Symbol.asyncIterator]();
    expect((await it.next()).value).toMatchObject({ type: 'user' });
    let next = it.next();
    await engine.cancel(session.id);
    expect((await next).value).toEqual({ type: 'done', reason: 'cancelled' });

    class Slow extends MemoryWorkspace {
      override exec(_command: string, options?: { signal?: AbortSignal }): Promise<ExecResult> {
        return new Promise((resolve) =>
          options?.signal?.addEventListener('abort', () =>
            resolve({ code: null, output: '', timedOut: false }),
          ),
        );
      }
    }
    const calls = world(async (_r, call) =>
      call === 1
        ? {
            text: '',
            toolCalls: [
              { id: 'c1', name: 'run_command', arguments: '{"command":"npm test"}' },
              { id: 'c2', name: 'list_files', arguments: '{}' },
            ],
          }
        : done,
    );
    engine = new Engine({ model: calls.model, workspace: () => new Slow() });
    session = await engine.createSession({ workspace: '/w', mode: 'auto' });
    it = engine.prompt(session.id, 'test it')[Symbol.asyncIterator]();
    const events: AgentEvent[] = [];
    for (;;) {
      const step = await it.next();
      if (step.done) break;
      events.push(step.value);
      if (step.value.type === 'tool_call') {
        next = it.next();
        await engine.cancel(session.id);
        const result = await next;
        if (!result.done) events.push(result.value);
      }
    }
    expect(events.slice(1).map((e) => e.type)).toEqual(['tool_call', 'tool_result', 'done']);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'cancelled' });
    expect(calls.requests).toHaveLength(1);
    // The next prompt starts clean, and its history answers both calls of the cancelled turn.
    await runPrompt({ engine, workspace: '/w', files: async () => ({}) }, session.id, 'again');
    expect(calls.requests[1]?.messages.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual([
      '\n(stopped)',
      'Cancelled.',
    ]);
  });
});
