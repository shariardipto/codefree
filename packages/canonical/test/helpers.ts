// SPDX-License-Identifier: Apache-2.0
import { collectStream, FORMATS, formatSse, SseParser } from '../src/index.js';
import type { CanonicalResponse, FormatId, StreamEvent } from '../src/types.js';
import reqAnthropic from './fixtures/request.anthropic-messages.json' with { type: 'json' };
import reqChat from './fixtures/request.openai-chat.json' with { type: 'json' };
import reqResponses from './fixtures/request.openai-responses.json' with { type: 'json' };
import resAnthropic from './fixtures/response.anthropic-messages.json' with { type: 'json' };
import resChat from './fixtures/response.openai-chat.json' with { type: 'json' };
import resResponses from './fixtures/response.openai-responses.json' with { type: 'json' };
import sseAnthropic from './fixtures/stream.anthropic-messages.sse?raw';
import sseChat from './fixtures/stream.openai-chat.sse?raw';
import sseResponses from './fixtures/stream.openai-responses.sse?raw';

export const REQUESTS: Record<FormatId, unknown> = {
  'openai-chat': reqChat,
  'openai-responses': reqResponses,
  'anthropic-messages': reqAnthropic,
};
export const RESPONSES: Record<FormatId, unknown> = {
  'openai-chat': resChat,
  'openai-responses': resResponses,
  'anthropic-messages': resAnthropic,
};
export const STREAMS: Record<FormatId, string> = {
  'openai-chat': sseChat,
  'openai-responses': sseResponses,
  'anthropic-messages': sseAnthropic,
};

/** Parse raw SSE text with a format's stream parser, feeding it in awkward 7-char chunks. */
export function parseStreamText(format: FormatId, text: string): StreamEvent[] {
  const sse = new SseParser();
  const parse = FORMATS[format].createStreamParser();
  const out: StreamEvent[] = [];
  for (let i = 0; i < text.length; i += 7)
    for (const e of sse.push(text.slice(i, i + 7))) out.push(...parse(e));
  for (const e of sse.flush()) out.push(...parse(e));
  return out;
}

export function renderStreamText(format: FormatId, events: StreamEvent[]): string {
  const render = FORMATS[format].createStreamRenderer({ includeUsage: true });
  return events.flatMap(render).map(formatSse).join('');
}

/**
 * What survives a trip through `target`: reasoning only replays to its own format (chat shows it as plain
 * text), and each format drops fields it cannot carry. Everything else must be identical.
 */
export function normalizeFor(res: CanonicalResponse, target: FormatId): CanonicalResponse {
  type Part = CanonicalResponse['content'][number];
  const content: Part[] = res.content.flatMap((p): Part[] => {
    if (p.type !== 'reasoning') return [p];
    if (target === 'openai-chat') return [{ type: 'reasoning', text: p.text }];
    return p.origin === target ? [{ ...p, origin: target }] : [];
  });
  const usage = { ...res.usage };
  if (target !== 'anthropic-messages') delete usage.cacheCreationInputTokens;
  if (target === 'anthropic-messages') delete usage.reasoningTokens;
  type Stop = CanonicalResponse['stopReason'];
  const hasTool = content.some((p) => p.type === 'tool_call');
  const lossyStop: Record<FormatId, (s: Stop) => Stop> = {
    'openai-chat': (s) => (s === 'stop_sequence' || s === 'pause_turn' || s === 'refusal' ? 'end_turn' : s),
    'openai-responses': (s) =>
      s === 'max_tokens' || s === 'content_filter' ? s : hasTool ? 'tool_use' : 'end_turn',
    'anthropic-messages': (s) => (s === 'content_filter' ? 'refusal' : s),
  };
  const out: CanonicalResponse = {
    id: res.id,
    model: res.model,
    created: target === 'anthropic-messages' ? 0 : res.created,
    content,
    stopReason: lossyStop[target](res.stopReason),
    usage,
  };
  if (target === 'anthropic-messages' && res.stopSequence !== undefined) out.stopSequence = res.stopSequence;
  return out;
}

/** Strip fields a parser adds that the comparison should ignore (origin tags on chat reasoning). */
export function stripOrigins(res: CanonicalResponse): CanonicalResponse {
  return {
    ...res,
    content: res.content.map((p) =>
      p.type === 'reasoning' && p.origin === 'openai-chat' ? { type: 'reasoning' as const, text: p.text } : p,
    ),
  };
}

export { collectStream };
