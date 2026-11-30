// SPDX-License-Identifier: Apache-2.0
// /mcp (ADR-027): MCP Streamable HTTP with one JSON reply per POST, tools named <source>.<tool>, the `mcp` token scope
// kept apart from `gateway`, and the client side that talks to a user's MCP server over a pipe.
import { describe, expect, it } from 'vitest';
import {
  MCP_PROTOCOL_VERSIONS,
  type McpCallResult,
  McpClient,
  type McpPipe,
  type McpSource,
  MemoryHealthStore,
} from '../src/index.js';
import { createGateway, generateToolToken, hashToken } from '../src/server/index.js';

const PORT = 4141;

const source = (name: string, calls: string[] = []): McpSource => ({
  name,
  tools: async () => [
    {
      name: 'echo',
      description: 'Echoes text.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
    { name: 'bad name!', inputSchema: { type: 'object' } },
  ],
  call: async (tool, args): Promise<McpCallResult> => {
    calls.push(`${name}.${tool}`);
    if (args.fail) throw new Error('The tool failed.');
    return { content: [{ type: 'text', text: String(args.text ?? '') }] };
  },
});

async function gateway(options: { sources?: McpSource[]; mcp?: boolean } = {}) {
  const tokens = new Map<string, string[]>();
  const mint = async (scopes: string[]) => {
    const token = generateToolToken();
    tokens.set(await hashToken(token), scopes);
    return token;
  };
  const handler = createGateway({
    port: PORT,
    adminToken: 'admin',
    tokens: {
      lookup: async (hash) => {
        const scopes = tokens.get(hash);
        return scopes ? { tool: 'client', profile: null, scopes } : undefined;
      },
    },
    resolver: {
      resolve: async () => ({ upstreams: [], policy: {} }),
      models: async () => [],
    },
    health: new MemoryHealthStore(),
    ...(options.mcp === false
      ? {}
      : { mcp: { hub: { sources: async () => options.sources ?? [] }, version: '0.1.0' } }),
  });
  const post = (token: string, body: unknown, headers: Record<string, string> = {}, path = '/mcp') =>
    handler(
      new Request(`http://127.0.0.1:${PORT}${path}`, {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${PORT}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    );
  const rpc = async (token: string, method: string, params: object = {}, id: number | string = 1) =>
    (await post(token, { jsonrpc: '2.0', id, method, params })).json() as Promise<Record<string, unknown>>;
  return { handler, mint, post, rpc };
}

describe('/mcp', () => {
  it('initializes, agreeing on a protocol version', async () => {
    const { mint, rpc, post } = await gateway();
    const token = await mint(['mcp']);
    expect(
      await rpc(token, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'c', version: '1' },
      }),
    ).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'codefree', version: '0.1.0' },
      },
    });
    expect(await rpc(token, 'initialize', { protocolVersion: '1999-01-01' })).toMatchObject({
      result: { protocolVersion: MCP_PROTOCOL_VERSIONS[0] },
    });
    // Notifications get an empty 202.
    const notified = await post(token, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notified.status).toBe(202);
    expect(await notified.text()).toBe('');
    expect(await rpc(token, 'ping', {}, 'p1')).toEqual({ jsonrpc: '2.0', id: 'p1', result: {} });
  });

  it('lists every source’s tools as <source>.<tool>, and calls the right one', async () => {
    const calls: string[] = [];
    const { mint, rpc } = await gateway({ sources: [source('codefree', calls), source('files', calls)] });
    const token = await mint(['mcp']);
    const list = await rpc(token, 'tools/list');
    expect((list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual([
      'codefree.echo',
      'files.echo',
    ]);
    expect(await rpc(token, 'tools/call', { name: 'files.echo', arguments: { text: 'hi' } })).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: 'hi' }] },
    });
    expect(calls).toEqual(['files.echo']);
    // A tool that fails answers with isError, so the model sees why; an unknown tool is a protocol error.
    expect(await rpc(token, 'tools/call', { name: 'files.echo', arguments: { fail: true } })).toMatchObject({
      result: { content: [{ type: 'text', text: 'The tool failed.' }], isError: true },
    });
    expect(await rpc(token, 'tools/call', { name: 'other.echo' })).toMatchObject({ error: { code: -32602 } });
    expect(await rpc(token, 'resources/list')).toMatchObject({ error: { code: -32601 } });
  });

  it('answers only POST, one message at a time', async () => {
    const { handler, mint, post } = await gateway();
    const token = await mint(['mcp']);
    const get = await handler(
      new Request(`http://127.0.0.1:${PORT}/mcp`, {
        headers: { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${token}`, accept: 'text/event-stream' },
      }),
    );
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    expect(await (await post(token, [{ jsonrpc: '2.0', id: 1, method: 'ping' }])).json()).toMatchObject({
      error: { code: -32600 },
    });
    const broken = await post(token, '{not json');
    expect(broken.status).toBe(400);
    expect(await broken.json()).toMatchObject({ error: { code: -32700 } });
  });

  it('needs a token with the mcp scope, and that token can’t call models', async () => {
    const { mint, post } = await gateway({ sources: [source('codefree')] });
    const modelsOnly = await mint(['gateway']);
    const mcpOnly = await mint(['mcp']);
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await post('cfk_unknown', ping)).status).toBe(401);
    const refused = await post(modelsOnly, ping);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: { message: expect.stringMatching(/may not use MCP/) },
    });
    expect((await post(mcpOnly, ping)).status).toBe(200);
    const chat = await post(
      mcpOnly,
      { model: 'm', messages: [{ role: 'user', content: 'hi' }] },
      {},
      '/v1/chat/completions',
    );
    expect(chat.status).toBe(403);
    // A browser page can't reach it either (no wildcard CORS).
    expect((await post(mcpOnly, ping, { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('is off unless the gateway is given a hub', async () => {
    const { mint, post } = await gateway({ mcp: false });
    expect((await post(await mint(['mcp']), { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(404);
  });
});

/** An MCP server on the other end of a pipe, written as the fixture script would be. */
function fixtureServer(options: { pages?: boolean; silent?: string[] } = {}) {
  const toServer: string[] = [];
  let push: ((line: string) => void) | undefined;
  let end: (() => void) | undefined;
  const lines: string[] = [];
  const messages: AsyncIterable<string> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = lines.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        const line = await new Promise<string | undefined>((resolve) => {
          push = resolve;
          end = () => resolve(undefined);
        });
        if (line === undefined) return;
        yield line;
      }
    },
  };
  const out = (message: object) => {
    const waiting = push;
    push = undefined;
    if (waiting) waiting(JSON.stringify(message));
    else lines.push(JSON.stringify(message));
  };
  const pipe: McpPipe = {
    messages,
    send(text) {
      toServer.push(text);
      const m = JSON.parse(text) as { id?: number; method?: string; params?: Record<string, unknown> };
      if (m.id === undefined || !m.method || options.silent?.includes(m.method)) return;
      if (m.method === 'initialize')
        out({
          jsonrpc: '2.0',
          id: m.id,
          result: { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} } },
        });
      else if (m.method === 'tools/list') {
        const second = m.params?.cursor === 'page-2';
        out({
          jsonrpc: '2.0',
          id: m.id,
          result: {
            tools: [{ name: second ? 'two' : 'one', inputSchema: { type: 'object' } }],
            ...(options.pages && !second ? { nextCursor: 'page-2' } : {}),
          },
        });
      } else if (m.method === 'tools/call')
        out({
          jsonrpc: '2.0',
          id: m.id,
          result: { content: [{ type: 'text', text: JSON.stringify(m.params) }] },
        });
    },
  };
  return { pipe, toServer, out, end: () => end?.() };
}

describe('McpClient', () => {
  it('initializes, follows pages of tools, calls a tool and answers the server’s ping', async () => {
    const server = fixtureServer({ pages: true });
    const client = new McpClient(server.pipe);
    expect(await client.initialize({ name: 'codefree', version: '0.1.0' })).toBe(MCP_PROTOCOL_VERSIONS[0]);
    expect(JSON.parse(server.toServer[1] ?? '{}')).toEqual({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect((await client.listTools()).map((t) => t.name)).toEqual(['one', 'two']);
    expect(await client.callTool('one', { a: 1 })).toEqual({
      content: [{ type: 'text', text: '{"name":"one","arguments":{"a":1}}' }],
    });
    server.out({ jsonrpc: '2.0', id: 'srv-1', method: 'ping' });
    server.out({ jsonrpc: '2.0', id: 'srv-2', method: 'sampling/createMessage', params: {} });
    await expect
      .poll(() => server.toServer.slice(-2).map((t) => JSON.parse(t)))
      .toEqual([
        { jsonrpc: '2.0', id: 'srv-1', result: {} },
        { jsonrpc: '2.0', id: 'srv-2', error: { code: -32601, message: 'Not supported.' } },
      ]);
  });

  it('times out, cancels, and fails what is pending when the server stops, saying why', async () => {
    const server = fixtureServer({ silent: ['tools/call'] });
    const client = new McpClient(server.pipe, { timeoutMs: 50, describe: () => 'Error: missing API key' });
    await client.initialize({ name: 'codefree', version: '0.1.0' });
    await expect(client.callTool('slow', {})).rejects.toThrow(/didn't answer tools\/call in time/);
    const controller = new AbortController();
    const cancelled = client.callTool('slow', {}, controller.signal);
    controller.abort();
    await expect(cancelled).rejects.toThrow('Cancelled.');
    expect(JSON.parse(server.toServer.at(-1) ?? '{}')).toMatchObject({ method: 'notifications/cancelled' });
    // The server exits while a request waits: it fails with the server's last words.
    const stopped = fixtureServer({ silent: ['initialize'] });
    const dying = new McpClient(stopped.pipe, { describe: () => 'Error: missing API key' });
    const waiting = dying.initialize({ name: 'c', version: '1' });
    stopped.end();
    await expect(waiting).rejects.toThrow('The MCP server stopped. Error: missing API key');
    await expect(dying.listTools()).rejects.toThrow(/stopped/);
  });

  it('refuses a server that speaks a protocol it doesn’t', async () => {
    const server = fixtureServer();
    const original = server.pipe.send;
    server.pipe.send = (text) => {
      const m = JSON.parse(text) as { id?: number; method?: string };
      if (m.method === 'initialize')
        server.out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2023-01-01' } });
      else original(text);
    };
    await expect(new McpClient(server.pipe).initialize({ name: 'c', version: '1' })).rejects.toThrow(
      /2023-01-01/,
    );
  });
});
