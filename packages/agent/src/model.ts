// SPDX-License-Identifier: Apache-2.0
// The engine's model client (doc/07-clients.md: the local gateway is the engine's only provider). Requests are
// OpenAI Chat with tools, sent to the gateway on this machine with a local tool token; the gateway picks the route
// and the provider (doc/04-gateway.md). The engine never calls a provider itself.

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  model: string;
  messages: ChatMessage[];
  /** Absent for the text-action fallback. */
  tools?: readonly ToolSpec[];
}

export interface ModelReply {
  text: string;
  /** `arguments` is JSON text, as the wire carries it. */
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  usage?: { inputTokens: number; outputTokens: number };
}

export type ModelClient = (request: ModelRequest, signal?: AbortSignal) => Promise<ModelReply>;

export class ModelError extends Error {
  override readonly name = 'ModelError';
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }

  /** The gateway has no route with tool calling for this model ("No route fits this request: 1 lacks tool calling"). */
  get toolsUnsupported(): boolean {
    return this.status === 400 && /\btool calling\b/i.test(this.message);
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content.map((part) => (isObject(part) && typeof part.text === 'string' ? part.text : '')).join('');
  return '';
}

/** A ModelClient for the local gateway at `baseUrl` (its root, e.g. http://127.0.0.1:4141). */
export function gatewayModel(options: { baseUrl: string; token: string; fetch?: typeof fetch }): ModelClient {
  const base = new URL(options.baseUrl);
  if (!LOOPBACK.has(base.hostname))
    throw new Error(`The agent talks only to the local gateway, not ${base.host}.`);
  const url = new URL('v1/chat/completions', base.href.endsWith('/') ? base.href : `${base.href}/`);
  const fetchFn = options.fetch ?? fetch;
  return async (request, signal) => {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        stream: false,
        ...(request.tools
          ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })) }
          : {}),
      }),
      ...(signal ? { signal } : {}),
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = isObject(body) ? body.error : undefined;
      const message = isObject(error) && typeof error.message === 'string' ? error.message : undefined;
      throw new ModelError(message ?? `The gateway answered ${response.status}.`, response.status);
    }
    const choice = isObject(body) && Array.isArray(body.choices) ? body.choices[0] : undefined;
    const message = isObject(choice) && isObject(choice.message) ? choice.message : undefined;
    if (!message) throw new ModelError('The gateway sent a reply with no message.', 502);
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const usage = isObject(body) && isObject(body.usage) ? body.usage : undefined;
    return {
      text: textOf(message.content),
      toolCalls: calls.flatMap((call, i) => {
        const fn = isObject(call) && isObject(call.function) ? call.function : undefined;
        if (!fn || typeof fn.name !== 'string') return [];
        return [
          {
            id: isObject(call) && typeof call.id === 'string' ? call.id : `call_${i}`,
            name: fn.name,
            arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          },
        ];
      }),
      ...(usage
        ? {
            usage: {
              inputTokens: Number(usage.prompt_tokens) || 0,
              outputTokens: Number(usage.completion_tokens) || 0,
            },
          }
        : {}),
    };
  };
}
