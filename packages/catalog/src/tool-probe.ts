// SPDX-License-Identifier: Apache-2.0
// The weekly tool-calling probe (doc/04-gateway.md, tool-calling quality; ADR-028). One request per model, with
// the maintainer's free-tier keys, asking for a weather lookup through a declared tool:
//   verified   the provider returned a structured call to get_weather, with JSON arguments naming Paris
//   recovered  the model wrote the call as text, and recoverToolCalls() turns it back into that call
//   broken     anything else: no call, the wrong tool, or arguments that don't parse
// A request the provider refuses or can't serve (rate limit, auth, network, server error) says nothing about the
// model, so it records nothing and the last result stands.
import { complete, type ProviderEndpoint, ProviderError } from '@codefree/adapters';
import type { CanonicalRequest } from '@codefree/canonical';
import { recoverToolCalls } from '@codefree/gateway-core';

export type ToolCallingStatus = 'verified' | 'recovered' | 'broken';

export interface ToolCalling {
  status: ToolCallingStatus;
  /** YYYY-MM-DD */
  checked: string;
}

export const PROBE_TOOL = {
  name: 'get_weather',
  description: 'Get the current weather for a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: 'The city name.' } },
    required: ['city'],
  },
};

export function probeRequest(model: string): CanonicalRequest {
  return {
    model,
    system: [{ type: 'text', text: 'You can call tools. Use one when it answers the question.' }],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is the weather in Paris right now? Use the get_weather tool.' },
        ],
      },
    ],
    tools: [PROBE_TOOL],
    maxOutputTokens: 300,
    stream: false,
  };
}

/** A call that asks for Paris's weather. */
function asksForParis(name: string, args: string): boolean {
  if (name !== PROBE_TOOL.name) return false;
  try {
    const parsed = JSON.parse(args) as { city?: unknown };
    return typeof parsed.city === 'string' && /paris/i.test(parsed.city);
  } catch {
    return false;
  }
}

/** Failures that are the provider's, not the model's: try again next week. */
const NOT_THE_MODEL = new Set([
  'rate_limited',
  'quota_exhausted',
  'auth',
  'network',
  'timeout',
  'server',
  'overloaded',
]);

export async function probeToolCalling(
  endpoint: ProviderEndpoint,
  model: string,
  options: { apiKey?: string; fetch?: typeof fetch; today: string },
): Promise<{ result?: ToolCalling; detail: string }> {
  let response: Awaited<ReturnType<typeof complete>>;
  try {
    response = await complete(endpoint, probeRequest(model), {
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    if (error instanceof ProviderError && NOT_THE_MODEL.has(error.kind))
      return { detail: `skipped: ${error.kind}` };
    const message = error instanceof Error ? error.message : String(error);
    return { result: { status: 'broken', checked: options.today }, detail: `request failed: ${message}` };
  }
  const calls = response.content.filter((p) => p.type === 'tool_call');
  if (calls.some((c) => asksForParis(c.name, c.arguments)))
    return { result: { status: 'verified', checked: options.today }, detail: 'structured call' };
  const text = response.content
    .filter((p) => p.type === 'text')
    .map((p) => (p as { text: string }).text)
    .join('');
  const recovered = recoverToolCalls(text, { tools: [PROBE_TOOL.name] });
  if (recovered?.calls.some((c) => asksForParis(c.name, c.arguments)))
    return { result: { status: 'recovered', checked: options.today }, detail: 'call written as text' };
  return {
    result: { status: 'broken', checked: options.today },
    detail: calls.length ? `wrong call: ${calls.map((c) => c.name).join(', ')}` : 'no tool call',
  };
}
