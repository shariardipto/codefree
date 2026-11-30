// SPDX-License-Identifier: Apache-2.0
// AgentEngine over JSON-RPC 2.0 (doc/07-clients.md: `codefree serve --stdio`). One JSON message per line. Methods
// are the AgentEngine methods by name, with named params:
//   createSession(SessionOptions) → SessionInfo        listSessions() → SessionInfo[]
//   getSession({sessionId}) → {info, events} | null    setMode({sessionId, mode})
//   prompt({sessionId, text}) → {reason}: while it runs, each event comes as an `event` notification
//     ({sessionId, event}); the reply follows the `done` event.
//   respond({sessionId, permissionId, decision})       cancel({sessionId})        undoAll({sessionId}) → {restored}
//   changes({sessionId}) → FileChange[]   keepFiles({sessionId, paths}) → {kept}   undoFiles({sessionId, paths}) → {restored}
// AgentError travels as error code -32000 with `data.code` set to its code, and comes back as an AgentError.
// A server can add methods of its own next to the engine's (`codefree serve --stdio` adds `complete`); clients call
// them with RpcEngine.call().
import {
  type AgentEngine,
  AgentError,
  type AgentEvent,
  type AgentMode,
  type FileChange,
  type PermissionDecision,
  type SessionInfo,
  type SessionOptions,
} from './types.js';

/** One message per call of `send`; `messages` yields the other side's messages until it closes. */
export interface MessagePipe {
  send(message: string): void;
  messages: AsyncIterable<string>;
}

type Id = number | string;
interface RpcRequest {
  jsonrpc: '2.0';
  id?: Id;
  method: string;
  params?: Record<string, unknown>;
}
interface RpcError {
  code: number;
  message: string;
  data?: { code?: string };
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const ENGINE_ERROR = -32000;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function str(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string') throw new AgentError('invalid', `${key} must be a string.`);
  return value;
}

function paths(params: Record<string, unknown>): string[] {
  const value = params.paths;
  if (!Array.isArray(value) || !value.every((p) => typeof p === 'string'))
    throw new AgentError('invalid', 'paths must be a list of strings.');
  return value;
}

/** Serves `engine` on `pipe` until the other side closes it. */
/** Methods a server adds next to the engine's: params in, a JSON result out. */
export type ExtraMethods = Readonly<Record<string, (params: Record<string, unknown>) => Promise<unknown>>>;

export async function serveEngine(
  engine: AgentEngine,
  pipe: MessagePipe,
  extra: ExtraMethods = {},
): Promise<void> {
  const send = (message: object) => pipe.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
  const fail = (id: Id | null, error: RpcError) => send({ id, error });
  const running = new Set<Promise<void>>();

  async function call(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'createSession':
        return engine.createSession(params as unknown as SessionOptions);
      case 'listSessions':
        return engine.listSessions();
      case 'getSession':
        return (await engine.getSession(str(params, 'sessionId'))) ?? null;
      case 'setMode':
        await engine.setMode(str(params, 'sessionId'), str(params, 'mode') as AgentMode);
        return null;
      case 'respond':
        await engine.respond(
          str(params, 'sessionId'),
          str(params, 'permissionId'),
          str(params, 'decision') as PermissionDecision,
        );
        return null;
      case 'cancel':
        await engine.cancel(str(params, 'sessionId'));
        return null;
      case 'undoAll':
        return engine.undoAll(str(params, 'sessionId'));
      case 'changes':
        return engine.changes(str(params, 'sessionId'));
      case 'keepFiles':
        return engine.keepFiles(str(params, 'sessionId'), paths(params));
      case 'undoFiles':
        return engine.undoFiles(str(params, 'sessionId'), paths(params));
      case 'prompt': {
        const sessionId = str(params, 'sessionId');
        let reason: string | undefined;
        for await (const event of engine.prompt(sessionId, str(params, 'text'))) {
          send({ method: 'event', params: { sessionId, event } });
          if (event.type === 'done') reason = event.reason;
        }
        return { reason };
      }
      default: {
        const added = Object.hasOwn(extra, method) ? extra[method] : undefined;
        if (added) return added(params);
        throw Object.assign(new Error(`No method ${method}.`), { rpcCode: METHOD_NOT_FOUND });
      }
    }
  }

  async function handle(request: RpcRequest): Promise<void> {
    const id = request.id ?? null;
    try {
      const result = await call(request.method, request.params ?? {});
      if (request.id !== undefined) send({ id, result: result ?? null });
    } catch (error) {
      if (request.id === undefined) return;
      if (error instanceof AgentError)
        fail(id, {
          code: error.code === 'invalid' ? INVALID_PARAMS : ENGINE_ERROR,
          message: error.message,
          data: { code: error.code },
        });
      else
        fail(id, {
          code: (error as { rpcCode?: number }).rpcCode ?? ENGINE_ERROR,
          message: error instanceof Error ? error.message : String(error),
        });
    }
  }

  for await (const line of pipe.messages) {
    if (!line.trim()) continue;
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch {
      fail(null, { code: PARSE_ERROR, message: 'Not valid JSON.' });
      continue;
    }
    if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      fail(
        isObject(request) && (typeof request.id === 'number' || typeof request.id === 'string')
          ? request.id
          : null,
        {
          code: INVALID_REQUEST,
          message: 'Not a JSON-RPC 2.0 request.',
        },
      );
      continue;
    }
    if (request.params !== undefined && !isObject(request.params)) {
      fail((request.id as Id) ?? null, { code: INVALID_PARAMS, message: 'params must be an object.' });
      continue;
    }
    // Requests run side by side: respond and cancel must get through while a prompt runs.
    const task = handle(request as unknown as RpcRequest).finally(() => running.delete(task));
    running.add(task);
  }
  // The client is gone: stop what's running, then let it finish.
  const sessions = await engine.listSessions().catch(() => []);
  await Promise.all(
    sessions
      .filter((s) => s.state === 'running' || s.state === 'waiting')
      .map((s) => engine.cancel(s.id).catch(() => {})),
  );
  await Promise.allSettled([...running]);
}

/** The lines of a byte stream, without their line ends. Reads only while iterated, so no line is dropped. */
export async function* readLines(stream: AsyncIterable<Uint8Array | string>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let end = buffer.indexOf('\n');
    while (end >= 0) {
      yield buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer) yield buffer.replace(/\r$/, '');
}

/** A queue that one consumer drains as an async iterator. */
export class Channel<T> implements AsyncIterableIterator<T> {
  private items: T[] = [];
  private waiting?: (result: IteratorResult<T>) => void;
  private failed?: (error: unknown) => void;
  private error: unknown;
  private closed = false;

  push(item: T) {
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      this.failed = undefined;
      resolve({ value: item, done: false });
    } else this.items.push(item);
  }

  close(error?: unknown) {
    if (this.closed) return;
    this.closed = true;
    this.error = error;
    if (this.waiting) {
      const [resolve, reject] = [this.waiting, this.failed];
      this.waiting = undefined;
      this.failed = undefined;
      if (error !== undefined) reject?.(error);
      else resolve({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this;
  }

  next(): Promise<IteratorResult<T>> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve({ value: item, done: false });
    if (this.closed)
      return this.error !== undefined
        ? Promise.reject(this.error)
        : Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve, reject) => {
      this.waiting = resolve;
      this.failed = reject;
    });
  }
}

/** An AgentEngine on the other end of a pipe (`codefree serve --stdio`): what clients like VS Code use. */
export class RpcEngine implements AgentEngine {
  private nextId = 1;
  private readonly calls = new Map<Id, { resolve(result: unknown): void; reject(error: unknown): void }>();
  /** The running prompt's events, by session. */
  private readonly streams = new Map<string, Channel<AgentEvent>>();
  private closed?: Error;
  /** Settles when the other side closes the pipe. */
  readonly finished: Promise<void>;

  constructor(private readonly pipe: MessagePipe) {
    this.finished = this.read();
  }

  private async read(): Promise<void> {
    try {
      for await (const line of this.pipe.messages) {
        if (!line.trim()) continue;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isObject(message)) continue;
        if (message.method === 'event' && isObject(message.params)) {
          const { sessionId, event } = message.params as { sessionId: string; event: AgentEvent };
          this.streams.get(sessionId)?.push(event);
          continue;
        }
        const id = message.id as Id;
        const call = this.calls.get(id);
        if (!call) continue;
        this.calls.delete(id);
        if (isObject(message.error)) {
          const error = message.error as unknown as RpcError;
          const code = error.data?.code;
          call.reject(
            code === 'no_session' || code === 'busy' || code === 'no_permission' || code === 'invalid'
              ? new AgentError(code, error.message)
              : new Error(error.message),
          );
        } else call.resolve(message.result);
      }
      this.closed = new Error('The agent engine closed the connection.');
    } catch (error) {
      this.closed = error instanceof Error ? error : new Error(String(error));
    }
    for (const call of this.calls.values()) call.reject(this.closed);
    this.calls.clear();
    for (const stream of this.streams.values()) stream.close(this.closed);
  }

  /** A method the server added next to the engine's (ExtraMethods). */
  call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.request<T>(method, params);
  }

  private request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.pipe.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  createSession(options: SessionOptions): Promise<SessionInfo> {
    return this.request('createSession', { ...options });
  }
  listSessions(): Promise<SessionInfo[]> {
    return this.request('listSessions');
  }
  async getSession(sessionId: string) {
    return (
      (await this.request<{ info: SessionInfo; events: AgentEvent[] } | null>('getSession', { sessionId })) ??
      undefined
    );
  }
  async setMode(sessionId: string, mode: AgentMode): Promise<void> {
    await this.request('setMode', { sessionId, mode });
  }
  async respond(sessionId: string, permissionId: string, decision: PermissionDecision): Promise<void> {
    await this.request('respond', { sessionId, permissionId, decision });
  }
  async cancel(sessionId: string): Promise<void> {
    await this.request('cancel', { sessionId });
  }
  undoAll(sessionId: string): Promise<{ restored: string[] }> {
    return this.request('undoAll', { sessionId });
  }
  changes(sessionId: string): Promise<FileChange[]> {
    return this.request('changes', { sessionId });
  }
  keepFiles(sessionId: string, paths: string[]): Promise<{ kept: string[] }> {
    return this.request('keepFiles', { sessionId, paths });
  }
  undoFiles(sessionId: string, paths: string[]): Promise<{ restored: string[] }> {
    return this.request('undoFiles', { sessionId, paths });
  }

  async *prompt(sessionId: string, text: string): AsyncIterable<AgentEvent> {
    if (this.streams.has(sessionId))
      throw new AgentError('busy', 'This session is already running a prompt.');
    const stream = new Channel<AgentEvent>();
    this.streams.set(sessionId, stream);
    // The reply comes after the done event; an error reply (busy, no_session) ends the stream with that error.
    this.request('prompt', { sessionId, text }).then(
      () => stream.close(),
      (error) => stream.close(error),
    );
    try {
      for (;;) {
        const { value, done } = await stream.next();
        if (done) return;
        yield value;
        if (value.type === 'done') return;
      }
    } finally {
      this.streams.delete(sessionId);
    }
  }
}
