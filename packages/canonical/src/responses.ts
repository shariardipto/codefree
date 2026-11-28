// SPDX-License-Identifier: Apache-2.0
// OpenAI Responses ⇄ canonical (what Codex speaks).

import { effortFromBudget } from './openai-chat.js';
import { jsonEvent } from './sse.js';
import type {
  BlockStart,
  CanonicalMessage,
  CanonicalRequest,
  CanonicalResponse,
  ContentPart,
  ImagePart,
  ResponseFormat,
  SseEvent,
  StopReason,
  StreamEvent,
  TextPart,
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

const ID = 'openai-responses' as const;
const KNOWN = new Set([
  'model',
  'input',
  'instructions',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'max_output_tokens',
  'temperature',
  'top_p',
  'reasoning',
  'text',
  'stream',
  'user',
  'metadata',
]);

function parseInputPart(raw: unknown, what: string): ContentPart {
  const p = rec(raw, what);
  switch (p.type) {
    case 'input_text':
    case 'output_text': {
      const part: TextPart = { type: 'text', text: str(p.text, `${what}.text`) };
      if (Array.isArray(p.annotations) && p.annotations.length > 0)
        part.citations = { origin: ID, data: p.annotations };
      return part;
    }
    case 'refusal':
      return { type: 'text', text: str(p.refusal, `${what}.refusal`) };
    case 'input_image': {
      const detail: ImagePart['detail'] =
        p.detail === 'auto' || p.detail === 'low' || p.detail === 'high' ? p.detail : undefined;
      if (typeof p.file_id === 'string')
        return compact({
          type: 'image' as const,
          source: { kind: 'file_id' as const, fileId: p.file_id },
          detail,
        });
      const url = str(p.image_url, `${what}.image_url`);
      const data = parseDataUrl(url);
      return compact({
        type: 'image' as const,
        source: data ? { kind: 'base64' as const, ...data } : { kind: 'url' as const, url },
        detail,
      });
    }
    case 'input_file': {
      const filename = optStr(p.filename, 'filename');
      if (typeof p.file_id === 'string')
        return compact({
          type: 'file' as const,
          source: { kind: 'file_id' as const, fileId: p.file_id },
          filename,
        });
      if (typeof p.file_url === 'string')
        return compact({
          type: 'file' as const,
          source: { kind: 'url' as const, url: p.file_url },
          filename,
        });
      const data = parseDataUrl(str(p.file_data, `${what}.file_data`));
      if (!data) throw new TranslationError(`${what}.file_data must be a data URL`);
      return compact({ type: 'file' as const, source: { kind: 'base64' as const, ...data }, filename });
    }
    default:
      throw new TranslationError(`unsupported input content type: ${String(p.type)}`);
  }
}

const partsOf = (content: unknown, what: string): ContentPart[] =>
  typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : arr(content, what).map((c, i) => parseInputPart(c, `${what}[${i}]`));

function summaryText(item: Json): string {
  if (!Array.isArray(item.summary)) return '';
  return item.summary
    .map((s) => (isRecord(s) && typeof s.text === 'string' ? s.text : ''))
    .filter((t) => t !== '')
    .join('\n\n');
}

function parseFormat(text: unknown): ResponseFormat | undefined {
  if (!isRecord(text) || !isRecord(text.format)) return undefined;
  const f = text.format;
  if (f.type === 'text' || f.type === 'json_object') return { type: f.type };
  if (f.type === 'json_schema') {
    return compact({
      type: 'json_schema' as const,
      name: str(f.name, 'text.format.name'),
      schema: rec(f.schema ?? {}, 'text.format.schema'),
      strict: optBool(f.strict),
      description: optStr(f.description, 'text.format.description'),
    });
  }
  throw new TranslationError(`unsupported text.format type: ${String(f.type)}`);
}

export function parseResponsesUsage(u: unknown): Usage {
  if (!isRecord(u)) return emptyUsage();
  const usage: Usage = {
    inputTokens: optNum(u.input_tokens, 'usage') ?? 0,
    outputTokens: optNum(u.output_tokens, 'usage') ?? 0,
  };
  const cached = isRecord(u.input_tokens_details)
    ? optNum(u.input_tokens_details.cached_tokens, 'usage')
    : undefined;
  const reasoning = isRecord(u.output_tokens_details)
    ? optNum(u.output_tokens_details.reasoning_tokens, 'usage')
    : undefined;
  if (cached) usage.cachedInputTokens = cached;
  if (reasoning) usage.reasoningTokens = reasoning;
  return usage;
}

export function buildResponsesUsage(u: Usage): Json {
  return {
    input_tokens: u.inputTokens,
    input_tokens_details: { cached_tokens: u.cachedInputTokens ?? 0 },
    output_tokens: u.outputTokens,
    output_tokens_details: { reasoning_tokens: u.reasoningTokens ?? 0 },
    total_tokens: u.inputTokens + u.outputTokens,
  };
}

function parseRequest(body: unknown): CanonicalRequest {
  const b = rec(body, 'request');
  const system: TextPart[] = [];
  const instructions = optStr(b.instructions, 'instructions');
  if (instructions) system.push({ type: 'text', text: instructions });
  const messages: CanonicalMessage[] = [];
  const pushAssistant = (part: ContentPart) => {
    const last = messages.at(-1);
    if (last?.role === 'assistant') last.content.push(part);
    else messages.push({ role: 'assistant', content: [part] });
  };

  const input = typeof b.input === 'string' ? [{ role: 'user', content: b.input }] : arr(b.input, 'input');
  input.forEach((raw, i) => {
    const it = rec(raw, `input[${i}]`);
    const type = it.type ?? 'message';
    if (type === 'message') {
      const role = str(it.role, `input[${i}].role`);
      const parts = partsOf(it.content, `input[${i}].content`);
      if (role === 'system' || role === 'developer') {
        for (const p of parts) {
          if (p.type !== 'text') throw new TranslationError('system input must be text');
          system.push(p);
        }
      } else if (role === 'user') messages.push({ role: 'user', content: parts });
      else if (role === 'assistant') for (const p of parts) pushAssistant(p);
      else throw new TranslationError(`unsupported input role: ${role}`);
    } else if (type === 'function_call') {
      pushAssistant({
        type: 'tool_call',
        id: str(it.call_id, 'call_id'),
        name: str(it.name, 'name'),
        arguments: str(it.arguments, 'arguments'),
      });
    } else if (type === 'function_call_output') {
      const output =
        typeof it.output === 'string'
          ? [{ type: 'text' as const, text: it.output }]
          : partsOf(it.output, `input[${i}].output`).filter(
              (p): p is TextPart | ImagePart => p.type === 'text' || p.type === 'image',
            );
      const part = { type: 'tool_result' as const, toolCallId: str(it.call_id, 'call_id'), content: output };
      const last = messages.at(-1);
      if (last?.role === 'tool') last.content.push(part);
      else messages.push({ role: 'tool', content: [part] });
    } else if (type === 'reasoning') {
      pushAssistant(
        compact({
          type: 'reasoning' as const,
          text: summaryText(it),
          encrypted: optStr(it.encrypted_content, 'encrypted_content'),
          itemId: optStr(it.id, 'id'),
          origin: ID,
        }),
      );
    } else {
      throw new TranslationError(`unsupported input item type: ${String(type)}`);
    }
  });

  const req: CanonicalRequest = { model: str(b.model, 'model'), system, messages, stream: b.stream === true };
  if (b.tools !== undefined && b.tools !== null) {
    req.tools = arr(b.tools, 'tools').map((raw, i) => {
      const t = rec(raw, `tools[${i}]`);
      if (t.type !== 'function') throw new TranslationError(`unsupported tool type: ${String(t.type)}`);
      return compact({
        name: str(t.name, 'tool name'),
        description: optStr(t.description, 'tool description'),
        parameters: isRecord(t.parameters) ? t.parameters : { type: 'object', properties: {} },
        strict: optBool(t.strict),
      });
    });
  }
  if (b.tool_choice === 'auto' || b.tool_choice === 'none' || b.tool_choice === 'required')
    req.toolChoice = b.tool_choice;
  else if (isRecord(b.tool_choice)) req.toolChoice = { name: str(b.tool_choice.name, 'tool_choice.name') };
  const parallel = optBool(b.parallel_tool_calls);
  if (parallel !== undefined) req.parallelToolCalls = parallel;
  const max = optNum(b.max_output_tokens, 'max_output_tokens');
  if (max !== undefined) req.maxOutputTokens = max;
  const temperature = optNum(b.temperature, 'temperature');
  if (temperature !== undefined) req.temperature = temperature;
  const topP = optNum(b.top_p, 'top_p');
  if (topP !== undefined) req.topP = topP;
  if (isRecord(b.reasoning)) {
    const r = compact({
      effort: optStr(b.reasoning.effort, 'reasoning.effort'),
      summary: optStr(b.reasoning.summary, 'reasoning.summary'),
    });
    if (Object.keys(r).length > 0) req.reasoning = r;
  }
  const responseFormat = parseFormat(b.text);
  if (responseFormat) req.responseFormat = responseFormat;
  const user = optStr(b.user, 'user');
  if (user) req.user = user;
  if (isRecord(b.metadata)) req.metadata = b.metadata as Record<string, string>;
  const extra = extras(b, KNOWN, ID);
  if (extra) req.extra = extra;
  return req;
}

function inputPart(p: ContentPart): Json {
  switch (p.type) {
    case 'text':
      return { type: 'input_text', text: p.text };
    case 'image':
      return compact({
        type: 'input_image',
        image_url:
          p.source.kind === 'url'
            ? p.source.url
            : p.source.kind === 'base64'
              ? toDataUrl(p.source.mediaType, p.source.data)
              : undefined,
        file_id: p.source.kind === 'file_id' ? p.source.fileId : undefined,
        detail: p.detail ?? 'auto',
      });
    case 'file':
      return compact({
        type: 'input_file',
        file_data: p.source.kind === 'base64' ? toDataUrl(p.source.mediaType, p.source.data) : undefined,
        file_url: p.source.kind === 'url' ? p.source.url : undefined,
        file_id: p.source.kind === 'file_id' ? p.source.fileId : undefined,
        filename: p.filename,
      });
    default:
      throw new TranslationError(`OpenAI Responses does not accept ${p.type} input in a user message`);
  }
}

function buildRequest(req: CanonicalRequest): Json {
  const input: Json[] = [];
  for (const m of req.messages) {
    if (m.role === 'user') {
      input.push({ type: 'message', role: 'user', content: m.content.map(inputPart) });
      continue;
    }
    if (m.role === 'tool') {
      for (const p of m.content) {
        if (p.type !== 'tool_result') continue;
        input.push({
          type: 'function_call_output',
          call_id: p.toolCallId,
          output: p.content.every((c) => c.type === 'text')
            ? p.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n\n')
            : p.content.map(inputPart),
        });
      }
      continue;
    }
    let text: TextPart[] = [];
    const flushText = () => {
      if (text.length > 0) {
        input.push({
          type: 'message',
          role: 'assistant',
          content: text.map((t) => ({
            type: 'output_text',
            text: t.text,
            annotations: t.citations?.origin === ID ? t.citations.data : [],
          })),
        });
      }
      text = [];
    };
    for (const p of m.content) {
      if (p.type === 'text') text.push(p);
      else if (p.type === 'tool_call') {
        flushText();
        input.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: p.arguments });
      } else if (p.type === 'reasoning' && keepPart(p, ID)) {
        flushText();
        input.push(
          compact({
            type: 'reasoning',
            id: p.itemId,
            summary: p.text ? [{ type: 'summary_text', text: p.text }] : [],
            encrypted_content: p.encrypted,
          }),
        );
      }
    }
    flushText();
  }

  const rf = req.responseFormat;
  const effort = req.reasoning?.effort ?? effortFromBudget(req.reasoning?.budgetTokens);
  const reasoning =
    req.reasoning?.enabled === false ? undefined : compact({ effort, summary: req.reasoning?.summary });
  return compact({
    model: req.model,
    instructions: req.system.length > 0 ? req.system.map((s) => s.text).join('\n\n') : undefined,
    input,
    tools: req.tools?.map((t) =>
      compact({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: t.strict ?? false,
      }),
    ),
    tool_choice:
      req.toolChoice === undefined
        ? undefined
        : typeof req.toolChoice === 'string'
          ? req.toolChoice
          : { type: 'function', name: req.toolChoice.name },
    parallel_tool_calls: req.parallelToolCalls,
    max_output_tokens: req.maxOutputTokens,
    temperature: req.temperature,
    top_p: req.topP,
    reasoning: reasoning && Object.keys(reasoning).length > 0 ? reasoning : undefined,
    text:
      rf === undefined
        ? undefined
        : {
            format:
              rf.type === 'json_schema'
                ? compact({
                    type: 'json_schema',
                    name: rf.name,
                    schema: rf.schema,
                    strict: rf.strict,
                    description: rf.description,
                  })
                : { type: rf.type },
          },
    stream: req.stream || undefined,
    user: req.user,
    metadata: req.metadata,
    // Privacy default: don't ask the provider to store conversations. Reasoning then travels encrypted.
    store: false,
    include: reasoning && Object.keys(reasoning).length > 0 ? ['reasoning.encrypted_content'] : undefined,
    ...sameFormatExtras(req.extra, ID),
  });
}

function stopFrom(response: Json, sawToolCall: boolean): StopReason {
  if (response.status === 'incomplete') {
    const reason = isRecord(response.incomplete_details) ? response.incomplete_details.reason : undefined;
    return reason === 'content_filter' ? 'content_filter' : 'max_tokens';
  }
  return sawToolCall ? 'tool_use' : 'end_turn';
}

function parseResponse(body: unknown): CanonicalResponse {
  const b = rec(body, 'response');
  const content: CanonicalResponse['content'] = [];
  let refusal = false;
  for (const raw of arr(b.output ?? [], 'output')) {
    const it = rec(raw, 'output item');
    if (it.type === 'message') {
      for (const rawPart of Array.isArray(it.content) ? it.content : []) {
        const p = rec(rawPart, 'output content');
        if (p.type === 'refusal') refusal = true;
        const part = parseInputPart(p, 'output content');
        if (part.type === 'text') content.push(part);
      }
    } else if (it.type === 'function_call') {
      content.push({
        type: 'tool_call',
        id: str(it.call_id, 'call_id'),
        name: str(it.name, 'name'),
        arguments: str(it.arguments, 'arguments'),
      });
    } else if (it.type === 'reasoning') {
      content.push(
        compact({
          type: 'reasoning' as const,
          text: summaryText(it),
          encrypted: optStr(it.encrypted_content, 'encrypted_content'),
          itemId: optStr(it.id, 'id'),
          origin: ID,
        }),
      );
    }
  }
  const sawTool = content.some((p) => p.type === 'tool_call');
  return {
    id: str(b.id, 'id'),
    model: str(b.model, 'model'),
    created: optNum(b.created_at, 'created_at') ?? 0,
    content,
    stopReason: refusal ? 'refusal' : stopFrom(b, sawTool),
    usage: parseResponsesUsage(b.usage),
  };
}

const itemIds = (responseId: string) => {
  const base = responseId.replace(/^(resp_|msg_|chatcmpl-)/, '');
  return {
    msg: (i: number) => `msg_${base}_${i}`,
    fc: (i: number) => `fc_${base}_${i}`,
    rs: (i: number) => `rs_${base}_${i}`,
  };
};

function outputItems(res: CanonicalResponse): Json[] {
  const ids = itemIds(res.id);
  const out: Json[] = [];
  res.content.forEach((p, i) => {
    if (p.type === 'text') {
      out.push({
        id: ids.msg(i),
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [
          {
            type: 'output_text',
            text: p.text,
            annotations: p.citations?.origin === ID ? p.citations.data : [],
          },
        ],
      });
    } else if (p.type === 'tool_call') {
      out.push({
        id: ids.fc(i),
        type: 'function_call',
        status: 'completed',
        call_id: p.id,
        name: p.name,
        arguments: p.arguments,
      });
    } else if (keepPart(p, ID)) {
      out.push(
        compact({
          id: p.itemId ?? ids.rs(i),
          type: 'reasoning',
          summary: p.text ? [{ type: 'summary_text', text: p.text }] : [],
          encrypted_content: p.encrypted,
        }),
      );
    }
  });
  return out;
}

function responseObject(res: CanonicalResponse, output: Json[]): Json {
  const incomplete = res.stopReason === 'max_tokens' || res.stopReason === 'content_filter';
  return {
    id: res.id,
    object: 'response',
    created_at: res.created,
    status: incomplete ? 'incomplete' : 'completed',
    incomplete_details: incomplete
      ? { reason: res.stopReason === 'max_tokens' ? 'max_output_tokens' : 'content_filter' }
      : null,
    model: res.model,
    output,
    usage: buildResponsesUsage(res.usage),
  };
}

const buildResponse = (res: CanonicalResponse): Json => responseObject(res, outputItems(res));

function createStreamParser(): (event: SseEvent) => StreamEvent[] {
  let next = 0;
  const keys = new Map<string, number>();
  let sawTool = false;
  const open = (out: StreamEvent[], key: string, block: BlockStart) => {
    const index = next++;
    keys.set(key, index);
    out.push({ type: 'block_start', index, block });
    return index;
  };

  return (event) => {
    const d = rec(JSON.parse(event.data), 'event');
    const out: StreamEvent[] = [];
    const oi = Number(d.output_index ?? 0);
    const ci = Number(d.content_index ?? 0);
    switch (d.type) {
      case 'response.created': {
        const r = rec(d.response, 'response');
        out.push({
          type: 'start',
          id: String(r.id ?? ''),
          model: String(r.model ?? ''),
          created: Number(r.created_at ?? 0),
        });
        break;
      }
      case 'response.output_item.added': {
        const it = rec(d.item, 'item');
        if (it.type === 'function_call') {
          sawTool = true;
          const index = open(out, `o${oi}`, {
            type: 'tool_call',
            id: str(it.call_id, 'call_id'),
            name: str(it.name, 'name'),
          });
          if (typeof it.arguments === 'string' && it.arguments)
            out.push({ type: 'tool_args_delta', index, json: it.arguments });
        } else if (it.type === 'reasoning') {
          open(
            out,
            `o${oi}`,
            compact({ type: 'reasoning' as const, itemId: optStr(it.id, 'id'), origin: ID }),
          );
        }
        break;
      }
      case 'response.content_part.added':
        open(out, `o${oi}c${ci}`, { type: 'text' });
        break;
      case 'response.output_text.delta':
      case 'response.refusal.delta': {
        const index = keys.get(`o${oi}c${ci}`);
        if (index !== undefined) out.push({ type: 'text_delta', index, text: String(d.delta ?? '') });
        break;
      }
      case 'response.content_part.done': {
        const index = keys.get(`o${oi}c${ci}`);
        if (index !== undefined) out.push({ type: 'block_stop', index });
        break;
      }
      case 'response.function_call_arguments.delta': {
        const index = keys.get(`o${oi}`);
        if (index !== undefined) out.push({ type: 'tool_args_delta', index, json: String(d.delta ?? '') });
        break;
      }
      case 'response.reasoning_summary_part.added': {
        const index = keys.get(`o${oi}`);
        if (index !== undefined && Number(d.summary_index ?? 0) > 0)
          out.push({ type: 'reasoning_delta', index, text: '\n\n' });
        break;
      }
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta': {
        const index = keys.get(`o${oi}`);
        if (index !== undefined) out.push({ type: 'reasoning_delta', index, text: String(d.delta ?? '') });
        break;
      }
      case 'response.output_item.done': {
        const it = rec(d.item, 'item');
        const index = keys.get(`o${oi}`);
        if (index === undefined) break;
        if (it.type === 'reasoning' && typeof it.encrypted_content === 'string') {
          out.push({ type: 'reasoning_encrypted', index, data: it.encrypted_content });
        }
        out.push({ type: 'block_stop', index });
        break;
      }
      case 'response.completed':
      case 'response.incomplete': {
        const r = rec(d.response, 'response');
        out.push({ type: 'finish', stopReason: stopFrom(r, sawTool), usage: parseResponsesUsage(r.usage) });
        break;
      }
      case 'response.failed': {
        const r = isRecord(d.response) ? d.response : {};
        const e = isRecord(r.error) ? r.error : {};
        out.push({
          type: 'error',
          error: { type: String(e.code ?? 'api_error'), message: String(e.message ?? 'response failed') },
        });
        break;
      }
      case 'error':
        out.push({
          type: 'error',
          error: { type: String(d.code ?? 'api_error'), message: String(d.message ?? 'error') },
        });
        break;
      default:
        break;
    }
    return out;
  };
}

function createStreamRenderer(): (event: StreamEvent) => SseEvent[] {
  let seq = 0;
  let meta = { id: '', model: '', created: 0 };
  const output: Json[] = [];
  const blocks = new Map<
    number,
    {
      kind: 'text' | 'tool' | 'reasoning';
      oi: number;
      id: string;
      acc: string;
      skip?: boolean;
      encrypted?: string;
    }
  >();
  const ev = (type: string, payload: Json): SseEvent =>
    jsonEvent({ type, sequence_number: seq++, ...payload }, type);
  const ids = () => itemIds(meta.id);
  const usageOf = (u: Usage) => buildResponsesUsage(u);

  return (event) => {
    switch (event.type) {
      case 'start': {
        meta = { id: event.id, model: event.model, created: event.created };
        const r = {
          id: meta.id,
          object: 'response',
          created_at: meta.created,
          status: 'in_progress',
          model: meta.model,
          output: [],
          usage: null,
        };
        return [ev('response.created', { response: r }), ev('response.in_progress', { response: r })];
      }
      case 'block_start': {
        const oi = output.length;
        if (event.block.type === 'text') {
          const id = ids().msg(oi);
          const item = { id, type: 'message', role: 'assistant', status: 'in_progress', content: [] };
          output.push(item);
          blocks.set(event.index, { kind: 'text', oi, id, acc: '' });
          return [
            ev('response.output_item.added', { output_index: oi, item }),
            ev('response.content_part.added', {
              item_id: id,
              output_index: oi,
              content_index: 0,
              part: { type: 'output_text', text: '', annotations: [] },
            }),
          ];
        }
        if (event.block.type === 'tool_call') {
          const id = ids().fc(oi);
          const item = {
            id,
            type: 'function_call',
            status: 'in_progress',
            call_id: event.block.id,
            name: event.block.name,
            arguments: '',
          };
          output.push(item);
          blocks.set(event.index, { kind: 'tool', oi, id, acc: '' });
          return [ev('response.output_item.added', { output_index: oi, item })];
        }
        if (event.block.origin !== ID) {
          blocks.set(event.index, { kind: 'reasoning', oi: -1, id: '', acc: '', skip: true });
          return [];
        }
        const id = event.block.itemId ?? ids().rs(oi);
        output.push({ id, type: 'reasoning', summary: [] });
        blocks.set(event.index, { kind: 'reasoning', oi, id, acc: '' });
        return [
          ev('response.output_item.added', {
            output_index: oi,
            item: { id, type: 'reasoning', summary: [] },
          }),
          ev('response.reasoning_summary_part.added', {
            item_id: id,
            output_index: oi,
            summary_index: 0,
            part: { type: 'summary_text', text: '' },
          }),
        ];
      }
      case 'text_delta': {
        const b = blocks.get(event.index);
        if (!b) return [];
        b.acc += event.text;
        return [
          ev('response.output_text.delta', {
            item_id: b.id,
            output_index: b.oi,
            content_index: 0,
            delta: event.text,
          }),
        ];
      }
      case 'tool_args_delta': {
        const b = blocks.get(event.index);
        if (!b) return [];
        b.acc += event.json;
        return [
          ev('response.function_call_arguments.delta', {
            item_id: b.id,
            output_index: b.oi,
            delta: event.json,
          }),
        ];
      }
      case 'reasoning_delta': {
        const b = blocks.get(event.index);
        if (!b || b.skip) return [];
        b.acc += event.text;
        return [
          ev('response.reasoning_summary_text.delta', {
            item_id: b.id,
            output_index: b.oi,
            summary_index: 0,
            delta: event.text,
          }),
        ];
      }
      case 'reasoning_encrypted': {
        const b = blocks.get(event.index);
        if (b && !b.skip) b.encrypted = event.data;
        return [];
      }
      case 'block_stop': {
        const b = blocks.get(event.index);
        if (!b || b.skip) return [];
        if (b.kind === 'text') {
          const part = { type: 'output_text', text: b.acc, annotations: [] };
          const item = { id: b.id, type: 'message', role: 'assistant', status: 'completed', content: [part] };
          output[b.oi] = item;
          return [
            ev('response.output_text.done', {
              item_id: b.id,
              output_index: b.oi,
              content_index: 0,
              text: b.acc,
            }),
            ev('response.content_part.done', { item_id: b.id, output_index: b.oi, content_index: 0, part }),
            ev('response.output_item.done', { output_index: b.oi, item }),
          ];
        }
        if (b.kind === 'tool') {
          const prev = output[b.oi] ?? {};
          const item = { ...prev, status: 'completed', arguments: b.acc };
          output[b.oi] = item;
          return [
            ev('response.function_call_arguments.done', {
              item_id: b.id,
              output_index: b.oi,
              arguments: b.acc,
            }),
            ev('response.output_item.done', { output_index: b.oi, item }),
          ];
        }
        const item = compact({
          id: b.id,
          type: 'reasoning',
          summary: b.acc ? [{ type: 'summary_text', text: b.acc }] : [],
          encrypted_content: b.encrypted,
        });
        output[b.oi] = item;
        return [
          ev('response.reasoning_summary_text.done', {
            item_id: b.id,
            output_index: b.oi,
            summary_index: 0,
            text: b.acc,
          }),
          ev('response.reasoning_summary_part.done', {
            item_id: b.id,
            output_index: b.oi,
            summary_index: 0,
            part: { type: 'summary_text', text: b.acc },
          }),
          ev('response.output_item.done', { output_index: b.oi, item }),
        ];
      }
      case 'finish': {
        const res: CanonicalResponse = {
          id: meta.id,
          model: meta.model,
          created: meta.created,
          content: [],
          stopReason: event.stopReason,
          usage: event.usage,
        };
        const r = responseObject(res, output);
        r.usage = usageOf(event.usage);
        return [
          ev(r.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: r }),
        ];
      }
      case 'error':
        return [ev('error', { code: event.error.type, message: event.error.message, param: null })];
      default:
        return [];
    }
  };
}

export const openaiResponses: WireFormat = {
  id: ID,
  parseRequest,
  buildRequest,
  parseResponse,
  buildResponse,
  createStreamParser,
  createStreamRenderer,
};
