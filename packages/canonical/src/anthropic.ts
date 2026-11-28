// SPDX-License-Identifier: Apache-2.0
// Anthropic Messages ⇄ canonical (what Claude Code speaks).
import { jsonEvent } from './sse.js';
import type {
  CacheHint,
  CanonicalMessage,
  CanonicalRequest,
  CanonicalResponse,
  ContentPart,
  ImagePart,
  MediaSource,
  SseEvent,
  StopReason,
  StreamEvent,
  TextPart,
  Usage,
  WireFormat,
} from './types.js';
import {
  argsToObject,
  arr,
  compact,
  emptyUsage,
  extras,
  isRecord,
  type Json,
  keepPart,
  objectToArgs,
  optBool,
  optNum,
  optStr,
  rec,
  sameFormatExtras,
  str,
  TranslationError,
} from './util.js';

const ID = 'anthropic-messages' as const;
const KNOWN = new Set([
  'model',
  'system',
  'messages',
  'tools',
  'tool_choice',
  'max_tokens',
  'temperature',
  'top_p',
  'top_k',
  'stop_sequences',
  'stream',
  'metadata',
  'thinking',
]);

/** Anthropic requires max_tokens; used when the client didn't send one. Safe for every Claude model. */
export const DEFAULT_MAX_TOKENS = 4096;
const EFFORT_BUDGET: Record<string, number> = { low: 2048, medium: 8192, high: 24576 };

const cacheOf = (v: unknown): CacheHint | undefined =>
  isRecord(v) && v.type === 'ephemeral'
    ? compact({ type: 'ephemeral' as const, ttl: optStr(v.ttl, 'ttl') })
    : undefined;
const cacheTo = (c: CacheHint | undefined) => (c ? compact({ type: c.type, ttl: c.ttl }) : undefined);

function parseSource(v: unknown, what: string): MediaSource {
  const s = rec(v, what);
  if (s.type === 'base64')
    return {
      kind: 'base64',
      mediaType: str(s.media_type, `${what}.media_type`),
      data: str(s.data, `${what}.data`),
    };
  if (s.type === 'url') return { kind: 'url', url: str(s.url, `${what}.url`) };
  if (s.type === 'file') return { kind: 'file_id', fileId: str(s.file_id, `${what}.file_id`) };
  throw new TranslationError(`unsupported ${what} type: ${String(s.type)}`);
}

function buildSource(s: MediaSource): Json {
  if (s.kind === 'base64') return { type: 'base64', media_type: s.mediaType, data: s.data };
  if (s.kind === 'url') return { type: 'url', url: s.url };
  return { type: 'file', file_id: s.fileId };
}

function parseText(b: Json): TextPart {
  const part: TextPart = { type: 'text', text: str(b.text, 'text') };
  const cache = cacheOf(b.cache_control);
  if (cache) part.cache = cache;
  if (Array.isArray(b.citations) && b.citations.length > 0)
    part.citations = { origin: ID, data: b.citations };
  return part;
}

function parseBlock(raw: unknown, what: string): ContentPart {
  const b = rec(raw, what);
  switch (b.type) {
    case 'text':
      return parseText(b);
    case 'image':
      return compact({
        type: 'image' as const,
        source: parseSource(b.source, `${what}.source`),
        cache: cacheOf(b.cache_control),
      });
    case 'document': {
      const src = rec(b.source, `${what}.source`);
      if (src.type === 'text') return { type: 'text', text: str(src.data, `${what}.source.data`) };
      return compact({
        type: 'file' as const,
        source: parseSource(src, `${what}.source`),
        filename: optStr(b.title, 'title'),
        cache: cacheOf(b.cache_control),
      });
    }
    case 'tool_use':
      return {
        type: 'tool_call',
        id: str(b.id, 'tool_use.id'),
        name: str(b.name, 'tool_use.name'),
        arguments: objectToArgs(b.input),
      };
    case 'tool_result': {
      const content =
        typeof b.content === 'string'
          ? [{ type: 'text' as const, text: b.content }]
          : b.content === undefined
            ? []
            : arr(b.content, `${what}.content`).map((c, i) => {
                const p = parseBlock(c, `${what}.content[${i}]`);
                if (p.type !== 'text' && p.type !== 'image')
                  throw new TranslationError('tool_result may hold text and images only');
                return p as TextPart | ImagePart;
              });
      return compact({
        type: 'tool_result' as const,
        toolCallId: str(b.tool_use_id, 'tool_use_id'),
        content,
        isError: optBool(b.is_error),
      });
    }
    case 'thinking':
      return compact({
        type: 'reasoning' as const,
        text: str(b.thinking, 'thinking'),
        signature: optStr(b.signature, 'signature'),
        origin: ID,
      });
    case 'redacted_thinking':
      return { type: 'reasoning', text: '', encrypted: str(b.data, 'redacted_thinking.data'), origin: ID };
    default:
      throw new TranslationError(`unsupported content block type: ${String(b.type)}`);
  }
}

const blocksOf = (content: unknown, what: string): ContentPart[] =>
  typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : arr(content, what).map((c, i) => parseBlock(c, `${what}[${i}]`));

export function parseAnthropicUsage(u: unknown): Usage {
  if (!isRecord(u)) return emptyUsage();
  const input = optNum(u.input_tokens, 'usage') ?? 0;
  const read = optNum(u.cache_read_input_tokens, 'usage') ?? 0;
  const creation = optNum(u.cache_creation_input_tokens, 'usage') ?? 0;
  const usage: Usage = {
    inputTokens: input + read + creation,
    outputTokens: optNum(u.output_tokens, 'usage') ?? 0,
  };
  if (read) usage.cachedInputTokens = read;
  if (creation) usage.cacheCreationInputTokens = creation;
  return usage;
}

export function buildAnthropicUsage(u: Usage): Json {
  const read = u.cachedInputTokens ?? 0;
  const creation = u.cacheCreationInputTokens ?? 0;
  return compact({
    input_tokens: Math.max(0, u.inputTokens - read - creation),
    output_tokens: u.outputTokens,
    cache_read_input_tokens: read || undefined,
    cache_creation_input_tokens: creation || undefined,
  });
}

const STOP_IN: Record<string, StopReason> = {
  end_turn: 'end_turn',
  max_tokens: 'max_tokens',
  stop_sequence: 'stop_sequence',
  tool_use: 'tool_use',
  pause_turn: 'pause_turn',
  refusal: 'refusal',
};
const mapStop = (s: unknown): StopReason => (typeof s === 'string' ? (STOP_IN[s] ?? 'end_turn') : 'end_turn');
const STOP_OUT: Record<StopReason, string> = {
  end_turn: 'end_turn',
  max_tokens: 'max_tokens',
  stop_sequence: 'stop_sequence',
  tool_use: 'tool_use',
  pause_turn: 'pause_turn',
  refusal: 'refusal',
  content_filter: 'refusal',
};

function parseRequest(body: unknown): CanonicalRequest {
  const b = rec(body, 'request');
  const system: TextPart[] =
    b.system === undefined
      ? []
      : typeof b.system === 'string'
        ? [{ type: 'text', text: b.system }]
        : arr(b.system, 'system').map((s, i) => parseText(rec(s, `system[${i}]`)));

  const messages: CanonicalMessage[] = [];
  arr(b.messages, 'messages').forEach((raw, i) => {
    const m = rec(raw, `messages[${i}]`);
    const role = str(m.role, `messages[${i}].role`);
    const parts = blocksOf(m.content, `messages[${i}].content`);
    if (role === 'assistant') {
      messages.push({ role: 'assistant', content: parts });
    } else if (role === 'user') {
      const results = parts.filter((p) => p.type === 'tool_result');
      const rest = parts.filter((p) => p.type !== 'tool_result');
      if (results.length > 0) messages.push({ role: 'tool', content: results });
      if (rest.length > 0) messages.push({ role: 'user', content: rest });
    } else {
      throw new TranslationError(`unsupported message role: ${role}`);
    }
  });

  const req: CanonicalRequest = { model: str(b.model, 'model'), system, messages, stream: b.stream === true };
  if (b.tools !== undefined) {
    req.tools = arr(b.tools, 'tools').map((raw, i) => {
      const t = rec(raw, `tools[${i}]`);
      if (t.type !== undefined && t.type !== 'custom')
        throw new TranslationError(`unsupported tool type: ${String(t.type)}`);
      return compact({
        name: str(t.name, 'tool name'),
        description: optStr(t.description, 'tool description'),
        parameters: isRecord(t.input_schema) ? t.input_schema : { type: 'object', properties: {} },
        cache: cacheOf(t.cache_control),
      });
    });
  }
  if (isRecord(b.tool_choice)) {
    const c = b.tool_choice;
    req.toolChoice =
      c.type === 'any'
        ? 'required'
        : c.type === 'none'
          ? 'none'
          : c.type === 'tool'
            ? { name: str(c.name, 'tool_choice.name') }
            : 'auto';
    if (c.disable_parallel_tool_use === true) req.parallelToolCalls = false;
  }
  const max = optNum(b.max_tokens, 'max_tokens');
  if (max !== undefined) req.maxOutputTokens = max;
  const temperature = optNum(b.temperature, 'temperature');
  if (temperature !== undefined) req.temperature = temperature;
  const topP = optNum(b.top_p, 'top_p');
  if (topP !== undefined) req.topP = topP;
  const topK = optNum(b.top_k, 'top_k');
  if (topK !== undefined) req.topK = topK;
  if (b.stop_sequences !== undefined)
    req.stop = arr(b.stop_sequences, 'stop_sequences').map((s) => str(s, 'stop'));
  if (isRecord(b.thinking)) {
    if (b.thinking.type === 'enabled')
      req.reasoning = compact({
        enabled: true,
        budgetTokens: optNum(b.thinking.budget_tokens, 'budget_tokens'),
      });
    else if (b.thinking.type === 'disabled') req.reasoning = { enabled: false };
  }
  if (isRecord(b.metadata) && typeof b.metadata.user_id === 'string') req.user = b.metadata.user_id;
  const extra = extras(b, KNOWN, ID);
  if (extra) req.extra = extra;
  return req;
}

function buildBlock(p: ContentPart): Json | undefined {
  switch (p.type) {
    case 'text':
      return compact({
        type: 'text',
        text: p.text,
        cache_control: cacheTo(p.cache),
        citations: p.citations?.origin === ID ? p.citations.data : undefined,
      });
    case 'image':
      return compact({ type: 'image', source: buildSource(p.source), cache_control: cacheTo(p.cache) });
    case 'file':
      return compact({
        type: 'document',
        source: buildSource(p.source),
        title: p.filename,
        cache_control: cacheTo(p.cache),
      });
    case 'audio':
      throw new TranslationError('Anthropic Messages does not accept audio input');
    case 'tool_call':
      return { type: 'tool_use', id: p.id, name: p.name, input: argsToObject(p.arguments) };
    case 'tool_result':
      return compact({
        type: 'tool_result',
        tool_use_id: p.toolCallId,
        content:
          p.content.length === 1 && p.content[0]?.type === 'text'
            ? p.content[0].text
            : p.content.map((c) => buildBlock(c)),
        is_error: p.isError,
      });
    case 'reasoning':
      if (!keepPart(p, ID)) return undefined;
      if (p.encrypted !== undefined && p.text === '') return { type: 'redacted_thinking', data: p.encrypted };
      return compact({ type: 'thinking', thinking: p.text, signature: p.signature });
  }
}

function buildRequest(req: CanonicalRequest): Json {
  const messages: Array<{ role: 'user' | 'assistant'; content: Json[] }> = [];
  for (const m of req.messages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = m.content.map(buildBlock).filter((b): b is Json => b !== undefined);
    if (content.length === 0) continue;
    const last = messages.at(-1);
    if (last && last.role === role) last.content.push(...content);
    else messages.push({ role, content });
  }

  let maxTokens = req.maxOutputTokens ?? DEFAULT_MAX_TOKENS;
  let thinking: Json | undefined;
  if (req.reasoning?.enabled === false) thinking = { type: 'disabled' };
  else {
    const budget =
      req.reasoning?.budgetTokens ??
      (req.reasoning?.effort ? EFFORT_BUDGET[req.reasoning.effort] : undefined);
    if (budget !== undefined) {
      thinking = { type: 'enabled', budget_tokens: budget };
      if (maxTokens <= budget) maxTokens = budget + DEFAULT_MAX_TOKENS;
    }
  }

  if (req.responseFormat?.type === 'json_schema') {
    throw new TranslationError('Anthropic Messages providers do not support response_format json_schema');
  }

  const hasCache = req.system.some((s) => s.cache);
  const system =
    req.system.length === 0
      ? undefined
      : req.system.length === 1 && !hasCache
        ? req.system[0]?.text
        : req.system.map((s) => buildBlock(s));

  let toolChoice: Json | undefined;
  if (req.toolChoice !== undefined) {
    toolChoice =
      req.toolChoice === 'required'
        ? { type: 'any' }
        : req.toolChoice === 'none'
          ? { type: 'none' }
          : req.toolChoice === 'auto'
            ? { type: 'auto' }
            : { type: 'tool', name: req.toolChoice.name };
  }
  if (req.parallelToolCalls === false && req.tools?.length) {
    toolChoice = { ...(toolChoice ?? { type: 'auto' }), disable_parallel_tool_use: true };
  }

  return compact({
    model: req.model,
    system,
    messages,
    tools: req.tools?.map((t) =>
      compact({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
        cache_control: cacheTo(t.cache),
      }),
    ),
    tool_choice: toolChoice,
    max_tokens: maxTokens,
    temperature: req.temperature,
    top_p: req.topP,
    top_k: req.topK,
    stop_sequences: req.stop,
    stream: req.stream || undefined,
    metadata: req.user ? { user_id: req.user } : undefined,
    thinking,
    ...sameFormatExtras(req.extra, ID),
  });
}

function parseResponse(body: unknown): CanonicalResponse {
  const b = rec(body, 'response');
  const content = arr(b.content, 'content').flatMap((raw, i) => {
    const p = parseBlock(raw, `content[${i}]`);
    return p.type === 'text' || p.type === 'tool_call' || p.type === 'reasoning' ? [p] : [];
  });
  return compact({
    id: str(b.id, 'id'),
    model: str(b.model, 'model'),
    created: 0,
    content,
    stopReason: mapStop(b.stop_reason),
    stopSequence: optStr(b.stop_sequence, 'stop_sequence'),
    usage: parseAnthropicUsage(b.usage),
  });
}

function buildResponse(res: CanonicalResponse): Json {
  return {
    id: res.id,
    type: 'message',
    role: 'assistant',
    model: res.model,
    content: res.content.map(buildBlock).filter((b) => b !== undefined),
    stop_reason: STOP_OUT[res.stopReason],
    stop_sequence: res.stopSequence ?? null,
    usage: buildAnthropicUsage(res.usage),
  };
}

function createStreamParser(): (event: SseEvent) => StreamEvent[] {
  let usage: Usage = emptyUsage();
  let stop: StopReason = 'end_turn';
  let stopSequence: string | undefined;

  return (event) => {
    const d = rec(JSON.parse(event.data), 'event');
    const out: StreamEvent[] = [];
    switch (d.type) {
      case 'message_start': {
        const msg = rec(d.message, 'message');
        usage = parseAnthropicUsage(msg.usage);
        out.push({
          type: 'start',
          id: String(msg.id ?? ''),
          model: String(msg.model ?? ''),
          created: 0,
          usage,
        });
        break;
      }
      case 'content_block_start': {
        const index = Number(d.index);
        const b = rec(d.content_block, 'content_block');
        if (b.type === 'text') {
          out.push({ type: 'block_start', index, block: { type: 'text' } });
          if (typeof b.text === 'string' && b.text) out.push({ type: 'text_delta', index, text: b.text });
        } else if (b.type === 'thinking') {
          out.push({ type: 'block_start', index, block: { type: 'reasoning', origin: ID } });
          if (typeof b.thinking === 'string' && b.thinking)
            out.push({ type: 'reasoning_delta', index, text: b.thinking });
        } else if (b.type === 'redacted_thinking') {
          out.push({ type: 'block_start', index, block: { type: 'reasoning', origin: ID } });
          out.push({ type: 'reasoning_encrypted', index, data: str(b.data, 'redacted_thinking.data') });
        } else if (b.type === 'tool_use') {
          out.push({
            type: 'block_start',
            index,
            block: { type: 'tool_call', id: str(b.id, 'id'), name: str(b.name, 'name') },
          });
          if (isRecord(b.input) && Object.keys(b.input).length > 0)
            out.push({ type: 'tool_args_delta', index, json: JSON.stringify(b.input) });
        } else {
          throw new TranslationError(`unsupported content block type: ${String(b.type)}`);
        }
        break;
      }
      case 'content_block_delta': {
        const index = Number(d.index);
        const delta = rec(d.delta, 'delta');
        if (delta.type === 'text_delta')
          out.push({ type: 'text_delta', index, text: String(delta.text ?? '') });
        else if (delta.type === 'thinking_delta')
          out.push({ type: 'reasoning_delta', index, text: String(delta.thinking ?? '') });
        else if (delta.type === 'signature_delta')
          out.push({ type: 'signature_delta', index, signature: String(delta.signature ?? '') });
        else if (delta.type === 'input_json_delta')
          out.push({ type: 'tool_args_delta', index, json: String(delta.partial_json ?? '') });
        break;
      }
      case 'content_block_stop':
        out.push({ type: 'block_stop', index: Number(d.index) });
        break;
      case 'message_delta': {
        const delta = isRecord(d.delta) ? d.delta : {};
        if (delta.stop_reason !== undefined && delta.stop_reason !== null) stop = mapStop(delta.stop_reason);
        if (typeof delta.stop_sequence === 'string') stopSequence = delta.stop_sequence;
        if (isRecord(d.usage)) {
          const u = parseAnthropicUsage({
            input_tokens:
              d.usage.input_tokens ??
              Math.max(
                0,
                usage.inputTokens - (usage.cachedInputTokens ?? 0) - (usage.cacheCreationInputTokens ?? 0),
              ),
            cache_read_input_tokens: d.usage.cache_read_input_tokens ?? usage.cachedInputTokens,
            cache_creation_input_tokens:
              d.usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens,
            output_tokens: d.usage.output_tokens,
          });
          usage = u;
        }
        break;
      }
      case 'message_stop':
        out.push(compact({ type: 'finish' as const, stopReason: stop, stopSequence, usage }));
        break;
      case 'error': {
        const e = isRecord(d.error) ? d.error : {};
        out.push({
          type: 'error',
          error: { type: String(e.type ?? 'api_error'), message: String(e.message ?? 'error') },
        });
        break;
      }
      default:
        break; // ping and future event types
    }
    return out;
  };
}

function createStreamRenderer(): (event: StreamEvent) => SseEvent[] {
  let next = 0;
  // canonical index → Anthropic index, or 'pending-reasoning' until we know if it is redacted.
  const map = new Map<number, number>();
  const pendingReasoning = new Set<number>();
  const skipped = new Set<number>();
  const ev = (type: string, payload: Json): SseEvent => jsonEvent({ type, ...payload }, type);

  const startReasoning = (index: number, redacted?: string): SseEvent[] => {
    pendingReasoning.delete(index);
    const a = next++;
    map.set(index, a);
    const block =
      redacted === undefined
        ? { type: 'thinking', thinking: '', signature: '' }
        : { type: 'redacted_thinking', data: redacted };
    return [ev('content_block_start', { index: a, content_block: block })];
  };

  return (event) => {
    switch (event.type) {
      case 'start':
        return [
          ev('message_start', {
            message: {
              id: event.id,
              type: 'message',
              role: 'assistant',
              model: event.model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: buildAnthropicUsage({
                inputTokens: event.usage?.inputTokens ?? 0,
                outputTokens: 0,
                ...event.usage,
              }),
            },
          }),
        ];
      case 'block_start': {
        if (event.block.type === 'reasoning') {
          if (event.block.origin !== ID) skipped.add(event.index);
          else pendingReasoning.add(event.index);
          return [];
        }
        const a = next++;
        map.set(event.index, a);
        const block =
          event.block.type === 'text'
            ? { type: 'text', text: '' }
            : { type: 'tool_use', id: event.block.id, name: event.block.name, input: {} };
        return [ev('content_block_start', { index: a, content_block: block })];
      }
      case 'reasoning_encrypted':
        if (skipped.has(event.index) || !pendingReasoning.has(event.index)) return [];
        return startReasoning(event.index, event.data);
      case 'text_delta':
      case 'reasoning_delta':
      case 'signature_delta':
      case 'tool_args_delta': {
        if (skipped.has(event.index)) return [];
        const out = pendingReasoning.has(event.index) ? startReasoning(event.index) : [];
        const a = map.get(event.index);
        if (a === undefined) return out;
        const delta =
          event.type === 'text_delta'
            ? { type: 'text_delta', text: event.text }
            : event.type === 'reasoning_delta'
              ? { type: 'thinking_delta', thinking: event.text }
              : event.type === 'signature_delta'
                ? { type: 'signature_delta', signature: event.signature }
                : { type: 'input_json_delta', partial_json: event.json };
        out.push(ev('content_block_delta', { index: a, delta }));
        return out;
      }
      case 'block_stop': {
        if (skipped.has(event.index)) return [];
        const out = pendingReasoning.has(event.index) ? startReasoning(event.index) : [];
        const a = map.get(event.index);
        if (a !== undefined) out.push(ev('content_block_stop', { index: a }));
        return out;
      }
      case 'finish':
        return [
          ev(
            'message_delta',
            compact({
              delta: { stop_reason: STOP_OUT[event.stopReason], stop_sequence: event.stopSequence ?? null },
              usage: buildAnthropicUsage(event.usage),
            }),
          ),
          ev('message_stop', {}),
        ];
      case 'error':
        return [ev('error', { error: { type: event.error.type, message: event.error.message } })];
      default:
        return [];
    }
  };
}

export const anthropicMessages: WireFormat = {
  id: ID,
  parseRequest,
  buildRequest,
  parseResponse,
  buildResponse,
  createStreamParser,
  createStreamRenderer,
};
