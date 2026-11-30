// SPDX-License-Identifier: Apache-2.0
// A scripted OpenAI-compatible model (AGENTS.md: tests never call live providers). Each chat request gets the
// script's next turn: text, tool calls, or both, as JSON or as an SSE stream. After the last turn it keeps answering
// with that turn. It records every request so a test can check what the agent sent. Gate C (e2e/gate-c) and the
// engine's tests both use it, as a provider behind the gateway or as the gateway itself.

export interface ScriptedTurn {
  content?: string;
  tool_calls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}

export interface Script {
  task: string;
  model: string;
  turns: ScriptedTurn[];
}

const USAGE = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };

function message(turn: ScriptedTurn) {
  return {
    role: 'assistant',
    content: turn.content ?? null,
    ...(turn.tool_calls
      ? {
          tool_calls: turn.tool_calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        }
      : {}),
  };
}

function sse(model: string, turn: ScriptedTurn): string {
  const chunk = (delta: unknown, finish: string | null, usage?: unknown) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-scripted',
      object: 'chat.completion.chunk',
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  let out = chunk({ role: 'assistant', content: '' }, null);
  if (turn.content) out += chunk({ content: turn.content }, null);
  for (const [index, c] of (turn.tool_calls ?? []).entries()) {
    out += chunk(
      { tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.name, arguments: '' } }] },
      null,
    );
    out += chunk({ tool_calls: [{ index, function: { arguments: JSON.stringify(c.arguments) } }] }, null);
  }
  out += chunk({}, turn.tool_calls ? 'tool_calls' : 'stop', USAGE);
  return `${out}data: [DONE]\n\n`;
}

/** A provider `fetch` that plays the script. */
export function scriptedModel(script: Script) {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  let next = 0;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.endsWith('/models'))
      return Response.json({
        object: 'list',
        data: [{ id: script.model, object: 'model', owned_by: 'scripted' }],
      });
    if (request.method !== 'POST' || !url.pathname.endsWith('/chat/completions'))
      return Response.json(
        { error: { message: `not scripted: ${request.method} ${url.pathname}` } },
        { status: 404 },
      );
    const body = (await request.json()) as Record<string, unknown>;
    requests.push({ url: request.url, body });
    const turn = script.turns[Math.min(next, script.turns.length - 1)] as ScriptedTurn;
    next += 1;
    if (body.stream)
      return new Response(sse(script.model, turn), { headers: { 'content-type': 'text/event-stream' } });
    return Response.json({
      id: 'chatcmpl-scripted',
      object: 'chat.completion',
      created: 1,
      model: script.model,
      choices: [{ index: 0, message: message(turn), finish_reason: turn.tool_calls ? 'tool_calls' : 'stop' }],
      usage: USAGE,
    });
  }) as typeof fetch;
  return { fetch: fetchFn, requests, turnsPlayed: () => next };
}
