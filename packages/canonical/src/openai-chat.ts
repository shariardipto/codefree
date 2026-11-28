// SPDX-License-Identifier: Apache-2.0
// OpenAI Chat Completions ⇄ canonical. Also the dialect most OpenAI-compatible providers speak.
import { jsonEvent } from './sse.js';
import type {
  CanonicalMessage,
  CanonicalRequest,
  CanonicalResponse,
  ContentPart,
  ImagePart,
  ResponseFormat,
  SseEvent,
  StopReason,
  StreamEvent,
  StreamRenderOptions,
  TextPart,
  ToolChoice,
  Usage,
  WireFormat,
} from './types.js';
import {
  arr,
  compact,
  emptyUsage,
  extras,
  isRecord,
  type Json,
  keepPart,
  optBool,
  optNum,
  optStr,
  parseDataUrl,
  rec,
  sameFormatExtras,
  str,
  TranslationError,
  toDataUrl,
} from './util.js';

const ID = 'openai-chat' as const;
const KNOWN = new Set([
  'model',
  'messages',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'max_tokens',
  'max_completion_tokens',
  'temperature',
  'top_p',
  'stop',
  'seed',
  'response_format',
  'reasoning_effort',
  'stream',
  'stream_options',
  'user',
  'metadata',
]);

function parseUserParts(content: unknown, what: string): ContentPart[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (content === null || content === undefined) return [];
  return arr(content, what).map((raw, i): ContentPart => {
    const p = rec(raw, `${what}[${i}]`);
    switch (p.type) {
      case 'text':
        return { type: 'text', text: str(p.text, `${what}[${i}].text`) };
      case 'image_url': {
        const img = rec(p.image_url, `${what}[${i}].image_url`);
        const url = str(img.url, `${what}[${i}].image_url.url`);
        const data = parseDataUrl(url);
        const part: ImagePart = {
          type: 'image',
          source: data ? { kind: 'base64', ...data } : { kind: 'url', url },
        };
        if (img.detail === 'auto' || img.detail === 'low' || img.detail === 'high') part.detail = img.detail;
        return part;
      }
      case 'input_audio': {
        const a = rec(p.input_audio, `${what}[${i}].input_audio`);
        return {
          type: 'audio',
          data: str(a.data, 'input_audio.data'),
          format: str(a.format, 'input_audio.format'),
        };
      }
      case 'file': {
        const f = rec(p.file, `${what}[${i}].file`);
        const fileData = optStr(f.file_data, 'file.file_data');
        const parsed = fileData ? parseDataUrl(fileData) : undefined;
        const filename = optStr(f.filename, 'file.filename');
        const source = parsed
          ? ({ kind: 'base64', ...parsed } as const)
          : ({ kind: 'file_id', fileId: str(f.file_id, 'file.file_id') } as const);
        return filename ? { type: 'file', source, filename } : { type: 'file', source };
      }
      case 'refusal':
        return { type: 'text', text: str(p.refusal, `${what}[${i}].refusal`) };
      default:
        throw new TranslationError(`unsupported content part type: ${String(p.type)}`);
    }
  });
}

const textOnly = (parts: ContentPart[], what: string): TextPart[] =>
  parts.map((p) => {
    if (p.type !== 'text') throw new TranslationError(`${what} must contain text only`);
    return p;
  });

function parseToolChoice(v: unknown): ToolChoice | undefined {
  if (v === undefined || v === null) return undefined;
  if (v === 'auto' || v === 'none' || v === 'required') return v;
  const c = rec(v, 'tool_choice');
  return { name: str(rec(c.function, 'tool_choice.function').name, 'tool_choice.function.name') };
}

function parseResponseFormat(v: unknown): ResponseFormat | undefined {
  if (v === undefined || v === null) return undefined;
  const f = rec(v, 'response_format');
  if (f.type === 'text' || f.type === 'json_object') return { type: f.type };
  if (f.type === 'json_schema') {
    const s = rec(f.json_schema, 'response_format.json_schema');
    return compact({
      type: 'json_schema' as const,
      name: str(s.name, 'json_schema.name'),
      schema: rec(s.schema ?? {}, 'json_schema.schema'),
      strict: optBool(s.strict),
      description: optStr(s.description, 'json_schema.description'),
    });
  }
  throw new TranslationError(`unsupported response_format type: ${String(f.type)}`);
}

export function parseChatUsage(u: unknown): Usage {
  if (!isRecord(u)) return emptyUsage();
  const usage: Usage = {
    inputTokens: optNum(u.prompt_tokens, 'usage') ?? 0,
    outputTokens: optNum(u.completion_tokens, 'usage') ?? 0,
  };
  const cached = isRecord(u.prompt_tokens_details)
    ? optNum(u.prompt_tokens_details.cached_tokens, 'usage')
    : undefined;
  const reasoning = isRecord(u.completion_tokens_details)
    ? optNum(u.completion_tokens_details.reasoning_tokens, 'usage')
    : undefined;
  if (cached) usage.cachedInputTokens = cached;
  if (reasoning) usage.reasoningTokens = reasoning;
  return usage;
}

export function buildChatUsage(u: Usage): Json {
  return compact({
    prompt_tokens: u.inputTokens,
    completion_tokens: u.outputTokens,
    total_tokens: u.inputTokens + u.outputTokens,
    prompt_tokens_details: u.cachedInputTokens ? { cached_tokens: u.cachedInputTokens } : undefined,
    completion_tokens_details: u.reasoningTokens ? { reasoning_tokens: u.reasoningTokens } : undefined,
  });
}

const FINISH_TO_STOP: Record<string, StopReason> = {
  stop: 'end_turn',
  length: 'max_tokens',
  tool_calls: 'tool_use',
  function_call: 'tool_use',
  content_filter: 'content_filter',
};
const mapFinish = (f: unknown): StopReason =>
  typeof f === 'string' ? (FINISH_TO_STOP[f] ?? 'end_turn') : 'end_turn';

const STOP_TO_FINISH: Record<StopReason, string> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  pause_turn: 'stop',
  refusal: 'stop',
  max_tokens: 'length',
  tool_use: 'tool_calls',
  content_filter: 'content_filter',
};

function parseRequest(body: unknown): CanonicalRequest {
  const b = rec(body, 'request');
  const system: TextPart[] = [];
  const messages: CanonicalMessage[] = [];
  arr(b.messages, 'messages').forEach((raw, i) => {
    const m = rec(raw, `messages[${i}]`);
    const role = str(m.role, `messages[${i}].role`);
    const name = optStr(m.name, 'name');
    if (role === 'system' || role === 'developer') {
      system.push(...textOnly(parseUserParts(m.content, `messages[${i}].content`), 'system message'));
    } else if (role === 'user') {
      messages.push(
        compact({
          role: 'user' as const,
          content: parseUserParts(m.content, `messages[${i}].content`),
          name,
        }),
      );
    } else if (role === 'assistant') {
      const content: ContentPart[] = [];
      const reasoning = optStr(m.reasoning_content, 'reasoning_content');
      if (reasoning) content.push({ type: 'reasoning', text: reasoning, origin: ID });
      content.push(...parseUserParts(m.content, `messages[${i}].content`));
      if (typeof m.refusal === 'string' && m.refusal) content.push({ type: 'text', text: m.refusal });
      if (m.tool_calls !== undefined && m.tool_calls !== null) {
        arr(m.tool_calls, 'tool_calls').forEach((rawCall, j) => {
          const c = rec(rawCall, `tool_calls[${j}]`);
          const fn = rec(c.function, `tool_calls[${j}].function`);
          content.push({
            type: 'tool_call',
            id: str(c.id, 'tool_call.id'),
            name: str(fn.name, 'tool_call.function.name'),
            arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          });
        });
      }
      messages.push(compact({ role: 'assistant' as const, content, name }));
    } else if (role === 'tool') {
      const content = parseUserParts(m.content, `messages[${i}].content`).filter(
        (p): p is TextPart | ImagePart => p.type === 'text' || p.type === 'image',
      );
      const part = { type: 'tool_result' as const, toolCallId: str(m.tool_call_id, 'tool_call_id'), content };
      const last = messages.at(-1);
      if (last?.role === 'tool') last.content.push(part);
      else messages.push({ role: 'tool', content: [part] });
    } else {
      throw new TranslationError(`unsupported message role: ${role}`);
    }
  });

  const req: CanonicalRequest = {
    model: str(b.model, 'model'),
    system,
    messages,
    stream: b.stream === true,
  };
  if (b.tools !== undefined && b.tools !== null) {
    req.tools = arr(b.tools, 'tools').map((raw, i) => {
      const t = rec(raw, `tools[${i}]`);
      if (t.type !== 'function') throw new TranslationError(`unsupported tool type: ${String(t.type)}`);
      const fn = rec(t.function, `tools[${i}].function`);
      return compact({
        name: str(fn.name, 'tool name'),
        description: optStr(fn.description, 'tool description'),
        parameters: isRecord(fn.parameters) ? fn.parameters : { type: 'object', properties: {} },
        strict: optBool(fn.strict),
      });
    });
  }
  const toolChoice = parseToolChoice(b.tool_choice);
  if (toolChoice !== undefined) req.toolChoice = toolChoice;
  const parallel = optBool(b.parallel_tool_calls);
  if (parallel !== undefined) req.parallelToolCalls = parallel;
  const maxTokens =
    optNum(b.max_completion_tokens, 'max_completion_tokens') ?? optNum(b.max_tokens, 'max_tokens');
  if (maxTokens !== undefined) req.maxOutputTokens = maxTokens;
  const temperature = optNum(b.temperature, 'temperature');
  if (temperature !== undefined) req.temperature = temperature;
  const topP = optNum(b.top_p, 'top_p');
  if (topP !== undefined) req.topP = topP;
  if (typeof b.stop === 'string') req.stop = [b.stop];
  else if (Array.isArray(b.stop)) req.stop = b.stop.map((s) => str(s, 'stop'));
  const seed = optNum(b.seed, 'seed');
  if (seed !== undefined) req.seed = seed;
  const responseFormat = parseResponseFormat(b.response_format);
  if (responseFormat) req.responseFormat = responseFormat;
  const effort = optStr(b.reasoning_effort, 'reasoning_effort');
  if (effort) req.reasoning = { effort };
  if (isRecord(b.stream_options) && b.stream_options.include_usage === true) req.streamUsage = true;
  const user = optStr(b.user, 'user');
  if (user) req.user = user;
  if (isRecord(b.metadata)) req.metadata = b.metadata as Record<string, string>;
  const extra = extras(b, KNOWN, ID);
  if (extra) req.extra = extra;
  return req;
}

function userContent(parts: ContentPart[]): string | Json[] {
  if (parts.length === 1 && parts[0]?.type === 'text') return parts[0].text;
  return parts.map((p): Json => {
    switch (p.type) {
      case 'text':
        return { type: 'text', text: p.text };
      case 'image':
        if (p.source.kind === 'file_id')
          throw new TranslationError('OpenAI Chat images need a URL or base64 data');
        return {
          type: 'image_url',
          image_url: compact({
            url: p.source.kind === 'url' ? p.source.url : toDataUrl(p.source.mediaType, p.source.data),
            detail: p.detail,
          }),
        };
      case 'audio':
        return { type: 'input_audio', input_audio: { data: p.data, format: p.format } };
      case 'file':
        if (p.source.kind === 'url')
          throw new TranslationError('OpenAI Chat files need base64 data or a file id');
        return {
          type: 'file',
          file: compact(
            p.source.kind === 'file_id'
              ? { file_id: p.source.fileId, filename: p.filename }
              : { file_data: toDataUrl(p.source.mediaType, p.source.data), filename: p.filename },
          ),
        };
      default:
        throw new TranslationError(`cannot place a ${p.type} part in a user message`);
    }
  });
}

const joinText = (parts: Array<{ type: string; text?: string }>) =>
  parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join('\n\n');

function buildRequest(req: CanonicalRequest): Json {
  const messages: Json[] = [];
  if (req.system.length > 0) messages.push({ role: 'system', content: joinText(req.system) });
  for (const m of req.messages) {
    if (m.role === 'tool' || m.content.some((p) => p.type === 'tool_result')) {
      for (const p of m.content) {
        if (p.type === 'tool_result') {
          messages.push({ role: 'tool', tool_call_id: p.toolCallId, content: joinText(p.content) });
        }
      }
      const rest = m.content.filter((p) => p.type !== 'tool_result');
      if (rest.length > 0) messages.push({ role: 'user', content: userContent(rest) });
      continue;
    }
    if (m.role === 'user') {
      messages.push(compact({ role: 'user', content: userContent(m.content), name: m.name }));
      continue;
    }
    const text = joinText(m.content);
    const calls = m.content.flatMap((p) =>
      p.type === 'tool_call'
        ? [{ id: p.id, type: 'function', function: { name: p.name, arguments: p.arguments } }]
        : [],
    );
    const reasoning = m.content
      .filter((p) => p.type === 'reasoning' && keepPart(p, ID))
      .map((p) => (p.type === 'reasoning' ? p.text : ''))
      .join('');
    messages.push(
      compact({
        role: 'assistant',
        content: text === '' && calls.length > 0 ? null : text,
        tool_calls: calls.length > 0 ? calls : undefined,
        reasoning_content: reasoning || undefined,
        name: m.name,
      }),
    );
  }

  const rf = req.responseFormat;
  return compact({
    model: req.model,
    messages,
    tools: req.tools?.map((t) => ({
      type: 'function',
      function: compact({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: t.strict,
      }),
    })),
    tool_choice:
      req.toolChoice === undefined
        ? undefined
        : typeof req.toolChoice === 'string'
          ? req.toolChoice
          : { type: 'function', function: { name: req.toolChoice.name } },
    parallel_tool_calls: req.parallelToolCalls,
    max_tokens: req.maxOutputTokens,
    temperature: req.temperature,
    top_p: req.topP,
    stop: req.stop,
    seed: req.seed,
    response_format:
      rf === undefined
        ? undefined
        : rf.type === 'json_schema'
          ? {
              type: 'json_schema',
              json_schema: compact({
                name: rf.name,
                schema: rf.schema,
                strict: rf.strict,
                description: rf.description,
              }),
            }
          : { type: rf.type },
    reasoning_effort: req.reasoning?.effort ?? effortFromBudget(req.reasoning?.budgetTokens),
    stream: req.stream || undefined,
    stream_options: req.stream && req.streamUsage ? { include_usage: true } : undefined,
    user: req.user,
    metadata: req.metadata,
    ...sameFormatExtras(req.extra, ID),
  });
}

/** Anthropic thinking budget → OpenAI effort, so Claude-style clients keep their reasoning setting. */
export function effortFromBudget(budget: number | undefined): string | undefined {
  if (budget === undefined) return undefined;
  return budget <= 2048 ? 'low' : budget <= 8192 ? 'medium' : 'high';
}

function parseResponse(body: unknown): CanonicalResponse {
  const b = rec(body, 'response');
  const choice = rec(arr(b.choices, 'choices')[0], 'choices[0]');
  const msg = rec(choice.message, 'choices[0].message');
  const content: CanonicalResponse['content'] = [];
  const reasoning = optStr(msg.reasoning_content, 'reasoning_content');
  if (reasoning) content.push({ type: 'reasoning', text: reasoning, origin: ID });
  if (typeof msg.content === 'string' && msg.content !== '')
    content.push({ type: 'text', text: msg.content });
  let stopReason = mapFinish(choice.finish_reason);
  if (typeof msg.refusal === 'string' && msg.refusal) {
    content.push({ type: 'text', text: msg.refusal });
    stopReason = 'refusal';
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const raw of msg.tool_calls) {
      const c = rec(raw, 'tool_call');
      const fn = rec(c.function, 'tool_call.function');
      content.push({
        type: 'tool_call',
        id: str(c.id, 'tool_call.id'),
        name: str(fn.name, 'tool_call.name'),
        arguments: typeof fn.arguments === 'string' ? fn.arguments : '{}',
      });
    }
  }
  return {
    id: str(b.id, 'id'),
    model: str(b.model, 'model'),
    created: optNum(b.created, 'created') ?? 0,
    content,
    stopReason,
    usage: parseChatUsage(b.usage),
  };
}

function buildResponse(res: CanonicalResponse): Json {
  const text = joinText(res.content);
  const calls = res.content.flatMap((p) =>
    p.type === 'tool_call'
      ? [{ id: p.id, type: 'function', function: { name: p.name, arguments: p.arguments } }]
      : [],
  );
  const reasoning = res.content.map((p) => (p.type === 'reasoning' ? p.text : '')).join('');
  return {
    id: res.id,
    object: 'chat.completion',
    created: res.created,
    model: res.model,
    choices: [
      {
        index: 0,
        message: compact({
          role: 'assistant',
          content: text === '' && calls.length > 0 ? null : text,
          refusal: res.stopReason === 'refusal' ? text : undefined,
          tool_calls: calls.length > 0 ? calls : undefined,
          reasoning_content: reasoning || undefined,
        }),
        finish_reason: STOP_TO_FINISH[res.stopReason],
        logprobs: null,
      },
    ],
    usage: buildChatUsage(res.usage),
  };
}

function createStreamParser(): (event: SseEvent) => StreamEvent[] {
  let started = false;
  let finished = false;
  let next = 0;
  let open: { kind: 'text' | 'reasoning' | 'tool'; index: number; tool?: number } | undefined;
  const toolBlocks = new Map<number, number>();
  let finish: StopReason | undefined;
  let usage: Usage | undefined;

  const close = (out: StreamEvent[]) => {
    if (open) out.push({ type: 'block_stop', index: open.index });
    open = undefined;
  };
  const ensure = (out: StreamEvent[], kind: 'text' | 'reasoning'): number => {
    if (open?.kind === kind) return open.index;
    close(out);
    const index = next++;
    out.push({
      type: 'block_start',
      index,
      block: kind === 'text' ? { type: 'text' } : { type: 'reasoning', origin: ID },
    });
    open = { kind, index };
    return index;
  };

  return (event) => {
    const out: StreamEvent[] = [];
    if (finished) return out;
    if (event.data.trim() === '[DONE]') {
      close(out);
      out.push({ type: 'finish', stopReason: finish ?? 'end_turn', usage: usage ?? emptyUsage() });
      finished = true;
      return out;
    }
    const chunk = rec(JSON.parse(event.data), 'chunk');
    if (isRecord(chunk.error)) {
      out.push({
        type: 'error',
        error: {
          type: String(chunk.error.type ?? 'api_error'),
          message: String(chunk.error.message ?? 'error'),
        },
      });
      return out;
    }
    if (!started) {
      started = true;
      out.push({
        type: 'start',
        id: String(chunk.id ?? ''),
        model: String(chunk.model ?? ''),
        created: Number(chunk.created ?? 0),
      });
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    for (const rawChoice of choices) {
      const choice = rec(rawChoice, 'choice');
      if ((choice.index ?? 0) !== 0) continue;
      const delta = isRecord(choice.delta) ? choice.delta : {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === 'string' && reasoning !== '') {
        out.push({ type: 'reasoning_delta', index: ensure(out, 'reasoning'), text: reasoning });
      }
      if (typeof delta.content === 'string' && delta.content !== '') {
        out.push({ type: 'text_delta', index: ensure(out, 'text'), text: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const rawCall of delta.tool_calls) {
          const c = rec(rawCall, 'tool_call delta');
          const k = typeof c.index === 'number' ? c.index : 0;
          const fn = isRecord(c.function) ? c.function : {};
          let index = toolBlocks.get(k);
          if (index === undefined) {
            close(out);
            index = next++;
            toolBlocks.set(k, index);
            out.push({
              type: 'block_start',
              index,
              block: { type: 'tool_call', id: String(c.id ?? `call_${k}`), name: String(fn.name ?? '') },
            });
            open = { kind: 'tool', index, tool: k };
          }
          if (typeof fn.arguments === 'string' && fn.arguments !== '') {
            out.push({ type: 'tool_args_delta', index, json: fn.arguments });
          }
        }
      }
      if (typeof choice.finish_reason === 'string') {
        finish = mapFinish(choice.finish_reason);
        close(out);
      }
    }
    if (isRecord(chunk.usage)) usage = parseChatUsage(chunk.usage);
    return out;
  };
}

function createStreamRenderer(options: StreamRenderOptions = {}): (event: StreamEvent) => SseEvent[] {
  let meta = { id: '', model: '', created: 0 };
  let toolCount = 0;
  const toolIndex = new Map<number, number>();
  const chunk = (delta: Json, finishReason: string | null = null): SseEvent =>
    jsonEvent({
      id: meta.id,
      object: 'chat.completion.chunk',
      created: meta.created,
      model: meta.model,
      choices: [{ index: 0, delta, finish_reason: finishReason, logprobs: null }],
    });

  return (event) => {
    switch (event.type) {
      case 'start':
        meta = { id: event.id, model: event.model, created: event.created };
        return [chunk({ role: 'assistant', content: '' })];
      case 'block_start':
        if (event.block.type !== 'tool_call') return [];
        toolIndex.set(event.index, toolCount);
        return [
          chunk({
            tool_calls: [
              {
                index: toolCount++,
                id: event.block.id,
                type: 'function',
                function: { name: event.block.name, arguments: '' },
              },
            ],
          }),
        ];
      case 'text_delta':
        return [chunk({ content: event.text })];
      case 'reasoning_delta':
        return [chunk({ reasoning_content: event.text })];
      case 'tool_args_delta':
        return [
          chunk({
            tool_calls: [{ index: toolIndex.get(event.index) ?? 0, function: { arguments: event.json } }],
          }),
        ];
      case 'finish': {
        const out = [chunk({}, STOP_TO_FINISH[event.stopReason])];
        if (options.includeUsage) {
          out.push(
            jsonEvent({
              id: meta.id,
              object: 'chat.completion.chunk',
              created: meta.created,
              model: meta.model,
              choices: [],
              usage: buildChatUsage(event.usage),
            }),
          );
        }
        out.push({ data: '[DONE]' });
        return out;
      }
      case 'error':
        return [
          jsonEvent({ error: { type: event.error.type, message: event.error.message } }),
          { data: '[DONE]' },
        ];
      default:
        return [];
    }
  };
}

export const openaiChat: WireFormat = {
  id: ID,
  parseRequest,
  buildRequest,
  parseResponse,
  buildResponse,
  createStreamParser,
  createStreamRenderer,
};
