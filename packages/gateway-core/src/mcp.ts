// SPDX-License-Identifier: Apache-2.0
// The gateway's MCP endpoint and MCP client (doc/04-gateway.md, /mcp; ADR-027). REVIEW REQUIRED.
//   - handleMcp(): MCP Streamable HTTP, answering each POST with one JSON reply (no server-sent streams). Tools come
//     from sources: Codefree's own (`codefree.*`, read only) and the user's servers that this device approved
//     (`<server>.<tool>`). The caller has already checked Host, Origin and a token with the `mcp` scope.
//   - McpClient: the gateway's side of a user's MCP server, over newline-delimited JSON-RPC (stdio).
// Runtime-neutral (R6): starting processes is the CLI's job.

/** Protocol versions this side speaks, newest first. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpCallResult {
  content: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** Tools under one name: `codefree`, or one of the user's servers. */
export interface McpSource {
  readonly name: string;
  tools(signal?: AbortSignal): Promise<McpTool[]>;
  call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult>;
}

export interface McpHub {
  /** The sources this device may use now: approved servers only. */
  sources(): Promise<McpSource[]>;
}

/** `<source>.<tool>`: what MCP clients accept as a tool name. */
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Id = string | number;

function reply(id: Id | null, payload: { result: unknown } | { error: { code: number; message: string } }) {
  return Response.json({ jsonrpc: '2.0', id, ...payload });
}

/** One POST to /mcp: a JSON-RPC request, notification or response. */
export async function handleMcp(
  body: unknown,
  hub: McpHub,
  server: { version: string },
  signal?: AbortSignal,
): Promise<Response> {
  if (Array.isArray(body))
    return reply(null, { error: { code: -32600, message: 'Batches are not supported.' } });
  if (!isObject(body) || body.jsonrpc !== '2.0')
    return reply(null, { error: { code: -32600, message: 'Not a JSON-RPC 2.0 message.' } });
  // Notifications and responses (to requests this server never sends) are accepted with nothing to say.
  if (body.id === undefined || typeof body.method !== 'string') return new Response(null, { status: 202 });
  const id = body.id as Id;
  const params = isObject(body.params) ? body.params : {};
  switch (body.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const version = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked)
        ? asked
        : MCP_PROTOCOL_VERSIONS[0];
      return reply(id, {
        result: {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'codefree', version: server.version },
          instructions:
            "Tools are named <server>.<tool>. codefree.* are Codefree's own, read only; the rest are the user's MCP servers that this device approved.",
        },
      });
    }
    case 'ping':
      return reply(id, { result: {} });
    case 'tools/list': {
      const tools: McpTool[] = [];
      for (const source of await hub.sources()) {
        let listed: McpTool[];
        try {
          listed = await source.tools(signal);
        } catch {
          continue; // a server that won't start lists nothing; calling it says why
        }
        for (const tool of listed) {
          const name = `${source.name}.${tool.name}`;
          if (TOOL_NAME.test(name)) tools.push({ ...tool, name });
        }
      }
      return reply(id, { result: { tools } });
    }
    case 'tools/call': {
      const full = typeof params.name === 'string' ? params.name : '';
      const dot = full.indexOf('.');
      const source = dot > 0 ? (await hub.sources()).find((s) => s.name === full.slice(0, dot)) : undefined;
      if (!source)
        return reply(id, {
          error: { code: -32602, message: `No tool ${full || '(none)'}: name a tool from tools/list.` },
        });
      const args = isObject(params.arguments) ? params.arguments : {};
      try {
        return reply(id, { result: await source.call(full.slice(dot + 1), args, signal) });
      } catch (error) {
        // A failed call is the tool's answer, so the model can see it and react (not a protocol error).
        return reply(id, { result: { content: [{ type: 'text', text: messageOf(error) }], isError: true } });
      }
    }
    default:
      return reply(id, { error: { code: -32601, message: `No method ${body.method}.` } });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The client side, for the user's servers.

/** Newline-delimited JSON-RPC: one message per `send`, and the other side's messages as they come. */
export interface McpPipe {
  send(message: string): void;
  messages: AsyncIterable<string>;
}

export class McpClientError extends Error {
  override readonly name = 'McpClientError';
}

export class McpClient {
  private nextId = 1;
  private readonly pending = new Map<Id, { resolve(v: unknown): void; reject(e: unknown): void }>();
  private closed?: Error;
  /** Settles when the server's output ends. */
  readonly finished: Promise<void>;

  constructor(
    private readonly pipe: McpPipe,
    private readonly options: { timeoutMs?: number; describe?: () => string } = {},
  ) {
    this.finished = this.read();
  }

  private async read(): Promise<void> {
    try {
      for await (const line of this.pipe.messages) {
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue; // servers sometimes log to stdout; skip what isn't JSON
        }
        if (!isObject(message)) continue;
        if (typeof message.method === 'string') {
          // A request from the server (roots, sampling, elicitation): only ping is answered.
          if (message.id !== undefined)
            this.pipe.send(
              JSON.stringify(
                message.method === 'ping'
                  ? { jsonrpc: '2.0', id: message.id, result: {} }
                  : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Not supported.' } },
              ),
            );
          continue;
        }
        const call = this.pending.get(message.id as Id);
        if (!call) continue;
        this.pending.delete(message.id as Id);
        if (isObject(message.error))
          call.reject(new McpClientError(String(message.error.message ?? 'MCP error')));
        else call.resolve(message.result);
      }
      this.closed = new McpClientError(`The MCP server stopped.${this.detail()}`);
    } catch (error) {
      this.closed = new McpClientError(`The MCP server stopped: ${messageOf(error)}`);
    }
    for (const call of this.pending.values()) call.reject(this.closed);
    this.pending.clear();
  }

  private detail(): string {
    const text = this.options.describe?.().trim();
    return text ? ` ${text.split('\n').slice(-3).join(' ')}` : '';
  }

  request<T>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpClientError(`The MCP server didn't answer ${method} in time.`));
      }, this.options.timeoutMs ?? 60_000);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      const abort = () => {
        this.pending.delete(id);
        done();
        this.pipe.send(
          JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } }),
        );
        reject(new McpClientError('Cancelled.'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(id, {
        resolve: (v) => {
          done();
          resolve(v as T);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      this.pipe.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  /** The handshake. Returns the version the server chose. */
  async initialize(client: { name: string; version: string }): Promise<string> {
    const result = await this.request<{ protocolVersion?: unknown }>('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSIONS[0],
      capabilities: {},
      clientInfo: client,
    });
    const version = String(result?.protocolVersion ?? '');
    if (!(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version))
      throw new McpClientError(
        `The MCP server speaks protocol ${version || '(none)'}, which Codefree doesn't.`,
      );
    this.pipe.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    return version;
  }

  /** Every tool, following pages (at most 50). */
  async listTools(signal?: AbortSignal): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const result = await this.request<{ tools?: unknown; nextCursor?: unknown }>(
        'tools/list',
        cursor ? { cursor } : {},
        signal,
      );
      for (const tool of Array.isArray(result?.tools) ? result.tools : [])
        if (isObject(tool) && typeof tool.name === 'string')
          tools.push({
            ...tool,
            inputSchema: isObject(tool.inputSchema) ? tool.inputSchema : { type: 'object' },
          } as McpTool);
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    const result = await this.request<McpCallResult>('tools/call', { name, arguments: args }, signal);
    return isObject(result) && Array.isArray(result.content)
      ? result
      : { content: [{ type: 'text', text: 'The MCP server sent an unexpected result.' }], isError: true };
  }
}
