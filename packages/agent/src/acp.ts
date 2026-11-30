// SPDX-License-Identifier: Apache-2.0
// `codefree acp`: AgentEngine over the Agent Client Protocol (doc/07-clients.md, ACP editors), for Zed, JetBrains and
// Neovim. REVIEW REQUIRED (permissions). Written from the protocol, version 1: JSON-RPC 2.0, one message per line.
//   editor → agent: initialize, authenticate, session/new, session/set_mode, session/prompt, session/cancel
//   agent → editor: session/update (message chunks, tool calls and their updates), session/request_permission
// The engine's rules stay in charge: modes are ACP session modes, every permission the engine asks for becomes a
// request to the editor, and a command that isn't rated safe can't be allowed for the whole session. An embedded file
// the editor sends is never passed on if it holds secrets (isSecretFile).
import type { MessagePipe } from './rpc.js';
import { isSecretFile } from './safety.js';
import {
  type AgentEngine,
  AgentError,
  type AgentEvent,
  type AgentMode,
  type PermissionDecision,
  type PermissionRequest,
  type ToolName,
} from './types.js';

export const ACP_PROTOCOL_VERSION = 1;

export const ACP_MODES: ReadonlyArray<{ id: AgentMode; name: string; description: string }> = [
  {
    id: 'ask',
    name: 'Ask before edits',
    description: 'Every edit, and every command that isn’t known to be safe, asks first.',
  },
  { id: 'auto', name: 'Edit automatically', description: 'Edits apply; risky commands still ask.' },
  { id: 'plan', name: 'Plan', description: 'Read only: no edits and no commands, just a plan.' },
];

const KIND: Readonly<Record<ToolName, string>> = {
  read_file: 'read',
  list_files: 'search',
  search: 'search',
  edit_file: 'edit',
  write_file: 'edit',
  run_command: 'execute',
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Id = number | string;

/** A tool call's title, as the editor shows it. */
function titleOf(name: string, input: Record<string, unknown>): string {
  const path = typeof input.path === 'string' ? input.path : '';
  switch (name) {
    case 'read_file':
      return `Read ${path}`;
    case 'edit_file':
      return `Edit ${path}`;
    case 'write_file':
      return `Write ${path}`;
    case 'search':
      return `Search for ${JSON.stringify(input.query ?? '')}`;
    case 'list_files':
      return 'List files';
    case 'run_command':
      return `Run ${String(input.command ?? '')}`;
    default:
      return name;
  }
}

/** The prompt as text: text blocks as they are, embedded files with their path, linked files by path. */
export function promptText(blocks: unknown): string {
  if (!Array.isArray(blocks)) throw new AgentError('invalid', 'prompt must be a list of content blocks.');
  const parts: string[] = [];
  for (const block of blocks) {
    if (!isObject(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'resource_link' && typeof block.uri === 'string')
      parts.push(`(See ${pathOf(block.uri)}.)`);
    else if (block.type === 'resource' && isObject(block.resource)) {
      const uri = String(block.resource.uri ?? '');
      const path = pathOf(uri);
      if (isSecretFile(path)) parts.push(`(${path} holds secrets, so it wasn’t sent.)`);
      else if (typeof block.resource.text === 'string')
        parts.push(`${path}:\n\`\`\`\n${block.resource.text}\n\`\`\``);
    }
  }
  return parts.join('\n\n');
}

function pathOf(uri: string): string {
  try {
    const url = new URL(uri);
    return url.protocol === 'file:' ? decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1') : uri;
  } catch {
    return uri;
  }
}

/** The permission options the editor offers. A risky command is allowed once at a time: it asks every time. */
export function permissionOptions(request: PermissionRequest) {
  const always = request.kind === 'edit' || request.risk === 'safe';
  return [
    { optionId: 'allow', name: request.kind === 'edit' ? 'Allow this edit' : 'Run it', kind: 'allow_once' },
    ...(always
      ? [
          {
            optionId: 'allow_session',
            name:
              request.kind === 'edit'
                ? 'Allow edits for this session'
                : 'Allow safe commands for this session',
            kind: 'allow_always',
          },
        ]
      : []),
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  ];
}

const STOP: Readonly<Record<string, string>> = {
  completed: 'end_turn',
  cancelled: 'cancelled',
  max_turns: 'max_turn_requests',
};

/** Serves `engine` over ACP on `pipe` until the editor closes it. */
export async function serveAcp(
  engine: AgentEngine,
  pipe: MessagePipe,
  agent: { name: string; version: string },
): Promise<void> {
  const send = (message: object) => pipe.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
  let nextId = 1;
  const waiting = new Map<Id, (result: unknown) => void>();
  const running = new Set<Promise<void>>();
  const roots = new Map<string, string>();

  /** A request to the editor; resolves with its result, or undefined if it answered with an error. */
  const ask = (method: string, params: object) =>
    new Promise<unknown>((resolve) => {
      const id = `codefree-${nextId++}`;
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  const update = (sessionId: string, value: object) =>
    send({ method: 'session/update', params: { sessionId, update: value } });

  async function prompt(sessionId: string, params: Record<string, unknown>) {
    const text = promptText(params.prompt);
    const root = roots.get(sessionId) ?? '';
    const where = (input: Record<string, unknown>) =>
      typeof input.path === 'string' && root
        ? [{ path: `${root.replace(/[\\/]+$/, '')}/${input.path}` }]
        : [];
    let lastCall: { id: string; name: string; input: Record<string, unknown> } | undefined;
    let done: Extract<AgentEvent, { type: 'done' }> | undefined;
    for await (const event of engine.prompt(sessionId, text)) {
      switch (event.type) {
        case 'text':
          update(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: event.text },
          });
          break;
        case 'tool_call':
          lastCall = { id: event.id, name: event.name, input: event.input };
          update(sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId: event.id,
            title: titleOf(event.name, event.input),
            kind: KIND[event.name] ?? 'other',
            status: 'pending',
            rawInput: event.input,
            locations: where(event.input),
          });
          break;
        case 'tool_result':
          update(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: event.id,
            status: event.ok ? 'completed' : 'failed',
            content: [{ type: 'content', content: { type: 'text', text: event.output } }],
          });
          break;
        case 'permission': {
          const call = lastCall;
          const answer = await ask('session/request_permission', {
            sessionId,
            toolCall: {
              toolCallId: call?.id ?? event.id,
              title: call ? titleOf(call.name, call.input) : event.request.tool,
              kind: KIND[event.request.tool] ?? 'other',
              status: 'pending',
              ...(event.request.diff
                ? { content: [{ type: 'content', content: { type: 'text', text: event.request.diff } }] }
                : event.request.command
                  ? {
                      content: [
                        { type: 'content', content: { type: 'text', text: `$ ${event.request.command}` } },
                      ],
                    }
                  : {}),
              ...(call ? { locations: where(call.input) } : {}),
            },
            options: permissionOptions(event.request),
          });
          const outcome = isObject(answer) && isObject(answer.outcome) ? answer.outcome : undefined;
          const chosen = outcome?.outcome === 'selected' ? String(outcome.optionId ?? '') : '';
          const allowed = permissionOptions(event.request).map((o) => o.optionId);
          if (outcome?.outcome === 'selected' && allowed.includes(chosen))
            await engine.respond(sessionId, event.id, chosen as PermissionDecision);
          else if (outcome?.outcome === 'selected') await engine.respond(sessionId, event.id, 'deny');
          else await engine.cancel(sessionId); // cancelled, or the editor couldn't answer
          break;
        }
        case 'done':
          done = event;
          break;
        default:
          break;
      }
    }
    if (done?.reason === 'failed') throw new Error(done.error ?? 'The agent stopped.');
    return { stopReason: STOP[done?.reason ?? 'completed'] ?? 'end_turn' };
  }

  async function call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { image: false, audio: false, embeddedContext: true },
          },
          authMethods: [],
          agentInfo: agent,
        };
      case 'authenticate':
        return {};
      case 'session/new': {
        if (typeof params.cwd !== 'string' || !params.cwd)
          throw new AgentError('invalid', 'cwd: the project folder.');
        const session = await engine.createSession({ workspace: params.cwd, title: 'Editor session' });
        roots.set(session.id, params.cwd);
        return {
          sessionId: session.id,
          modes: { currentModeId: session.mode, availableModes: ACP_MODES },
        };
      }
      case 'session/set_mode': {
        const mode = ACP_MODES.find((m) => m.id === params.modeId);
        if (!mode)
          throw new AgentError('invalid', `modeId: one of ${ACP_MODES.map((m) => m.id).join(', ')}.`);
        await engine.setMode(sessionId, mode.id);
        update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: mode.id });
        return {};
      }
      case 'session/prompt':
        return prompt(sessionId, params);
      case 'session/cancel':
        await engine.cancel(sessionId);
        return null;
      default:
        throw Object.assign(new Error(`No method ${method}.`), { rpcCode: -32601 });
    }
  }

  async function handle(message: Record<string, unknown>) {
    const id = message.id as Id | undefined;
    try {
      const result = await call(String(message.method), isObject(message.params) ? message.params : {});
      if (id !== undefined) send({ id, result: result ?? null });
    } catch (error) {
      if (id === undefined) return;
      const code =
        error instanceof AgentError
          ? error.code === 'invalid' || error.code === 'no_session'
            ? -32602
            : -32000
          : ((error as { rpcCode?: number }).rpcCode ?? -32603);
      send({ id, error: { code, message: messageOf(error) } });
    }
  }

  for await (const line of pipe.messages) {
    if (!line.trim()) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: 'Not valid JSON.' } });
      continue;
    }
    if (!isObject(message)) continue;
    // An answer to one of our requests (a permission).
    if (message.method === undefined && message.id !== undefined) {
      const resolve = waiting.get(message.id as Id);
      waiting.delete(message.id as Id);
      resolve?.(isObject(message.error) ? undefined : message.result);
      continue;
    }
    if (typeof message.method !== 'string') continue;
    // Side by side: a cancel or a permission answer must get through while a prompt runs.
    const task = handle(message).finally(() => running.delete(task));
    running.add(task);
  }
  // The editor is gone: answer what's waiting as cancelled, stop what runs, then let it finish.
  for (const resolve of waiting.values()) resolve(undefined);
  waiting.clear();
  const sessions = await engine.listSessions().catch(() => []);
  await Promise.all(
    sessions
      .filter((s) => s.state === 'running' || s.state === 'waiting')
      .map((s) => engine.cancel(s.id).catch(() => {})),
  );
  await Promise.allSettled([...running]);
}
