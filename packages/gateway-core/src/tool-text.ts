// SPDX-License-Identifier: Apache-2.0
// Tool calls written as text (doc/04-gateway.md, tool-calling quality). Some models, mostly open-weight ones behind
// OpenAI-compatible APIs, answer a tool-enabled request by spelling the call out in their chat template's markup
// instead of returning a structured call. recoverToolCalls() turns that text back into tool calls, and
// splitStreamText() tells a streaming gateway which text it can pass on now and which to hold back until it knows
// whether a call is coming.
//
// Safety rule: a call is recovered only if it names a tool the request declared and its arguments are a JSON
// object. Everything else stays text, untouched.

/** Same shape as the canonical tool call (packages/canonical ToolCallPart, without its `type`). */
export interface RecoveredToolCall {
  id: string;
  name: string;
  /** JSON object text. */
  arguments: string;
}

export interface Recovery {
  /** The text left once recovered calls are taken out. */
  text: string;
  calls: RecoveredToolCall[];
}

export interface RecoverOptions {
  /** Names of the tools the request declared. */
  tools: Iterable<string>;
  newId?: () => string;
}

// ---------------------------------------------------------------------------------------------------------------
// JSON scanning

/** End index (exclusive) of the JSON object or array that starts at `start`, by bracket matching. */
function jsonEnd(text: string, start: number): number | undefined {
  const open = text[start];
  if (open !== '{' && open !== '[') return undefined;
  const stack: string[] = [];
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return undefined;
      if (stack.length === 0) return i + 1;
    }
  }
  return undefined;
}

/** Every complete JSON object or array in `text`, in order. Non-JSON text between them is skipped. */
function jsonValues(text: string): unknown[] {
  const values: unknown[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{' && text[i] !== '[') continue;
    const end = jsonEnd(text, i);
    if (end === undefined) continue;
    try {
      values.push(JSON.parse(text.slice(i, end)));
      i = end - 1;
    } catch {
      // Not JSON after all; keep scanning from the next character.
    }
  }
  return values;
}

// ---------------------------------------------------------------------------------------------------------------
// Call shapes

interface Draft {
  name: string;
  args: Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Arguments as an object: given as one, as JSON text of one, or absent (no arguments). */
function argumentsOf(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined) return {};
  if (isObject(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isObject(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Calls in a parsed JSON value: {name, arguments|parameters|args|input}, {function: {…}}, or an array of these. */
function draftsIn(value: unknown): Draft[] {
  if (Array.isArray(value)) return value.flatMap((item) => draftsIn(item));
  if (!isObject(value)) return [];
  if (isObject(value.function)) return draftsIn(value.function);
  if (typeof value.name !== 'string') return [];
  const args = argumentsOf(value.arguments ?? value.parameters ?? value.args ?? value.input);
  return args ? [{ name: value.name, args }] : [];
}

/** Forms that name the tool outside the JSON (`<function=NAME>{…}`, `NAME[ARGS]{…}`): the object is the arguments. */
const namedDraft = (name: string, value: unknown): Draft[] =>
  isObject(value) ? [{ name, args: value }] : [];

const normaliseName = (name: string): string => name.trim().replace(/^functions\./, '');

// ---------------------------------------------------------------------------------------------------------------
// Dialects: each finds segments [start, end) of `text` and the calls in them.

interface Segment {
  start: number;
  end: number;
  drafts: Draft[];
}

const TAGS = ['tool_call', 'tool_calls', 'tool_use', 'function_call'];

function tagged(text: string): Segment[] {
  const out: Segment[] = [];
  const open = new RegExp(`<(${TAGS.join('|')})>`, 'g');
  for (const m of text.matchAll(open)) {
    const start = m.index ?? 0;
    const bodyStart = start + m[0].length;
    const close = `</${m[1]}>`;
    const closeAt = text.indexOf(close, bodyStart);
    const end = closeAt === -1 ? text.length : closeAt + close.length;
    const body = text.slice(bodyStart, closeAt === -1 ? text.length : closeAt);
    out.push({ start, end, drafts: jsonValues(body).flatMap((v) => draftsIn(v)) });
  }
  return out;
}

function functionTags(text: string): Segment[] {
  const out: Segment[] = [];
  for (const m of text.matchAll(/<function=([\w.-]+)>\s*/g)) {
    const start = m.index ?? 0;
    const jsonStart = start + m[0].length;
    const jsonStop = jsonEnd(text, jsonStart);
    if (jsonStop === undefined) continue;
    let value: unknown;
    try {
      value = JSON.parse(text.slice(jsonStart, jsonStop));
    } catch {
      continue;
    }
    const tail = /^\s*<\/function>/.exec(text.slice(jsonStop));
    out.push({ start, end: jsonStop + (tail ? tail[0].length : 0), drafts: namedDraft(m[1] ?? '', value) });
  }
  return out;
}

/** `[TOOL_CALLS] [...]`, `[TOOL_CALLS]name[ARGS]{…}` and `<|python_tag|>{…}`: a marker, then JSON to the end. */
function markerToEnd(text: string): Segment[] {
  const out: Segment[] = [];
  for (const marker of ['[TOOL_CALLS]', '<|python_tag|>']) {
    const start = text.indexOf(marker);
    if (start === -1) continue;
    const body = text.slice(start + marker.length);
    const drafts: Draft[] = [];
    const named = [...body.matchAll(/([\w.-]+)\[ARGS\]/g)];
    if (named.length > 0) {
      for (const m of named) {
        const at = (m.index ?? 0) + m[0].length;
        const stop = jsonEnd(body, at);
        if (stop === undefined) continue;
        try {
          drafts.push(...namedDraft(m[1] ?? '', JSON.parse(body.slice(at, stop))));
        } catch {
          // Malformed arguments: this call stays text.
        }
      }
    } else {
      for (const value of jsonValues(body)) drafts.push(...draftsIn(value));
    }
    out.push({ start, end: text.length, drafts });
  }
  return out;
}

const TOOL_FENCE = /```(json|tool_calls?|function_call)?[^\S\n]*\n([\s\S]*?)```/g;

function fenced(text: string): Segment[] {
  const out: Segment[] = [];
  for (const m of text.matchAll(TOOL_FENCE)) {
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length, drafts: jsonValues(m[2] ?? '').flatMap((v) => draftsIn(v)) });
  }
  return out;
}

function bare(text: string): Segment[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return [];
  const start = text.indexOf(trimmed);
  if (jsonEnd(text, start) !== start + trimmed.length) return [];
  try {
    return [{ start, end: start + trimmed.length, drafts: draftsIn(JSON.parse(trimmed)) }];
  } catch {
    return [];
  }
}

const defaultId = (): string => `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;

/**
 * Recovers tool calls from model text. Returns undefined when there is nothing to recover. A segment is taken out
 * of the text only if every call in it is valid; otherwise the whole segment stays as text.
 */
export function recoverToolCalls(text: string, options: RecoverOptions): Recovery | undefined {
  const declared = new Set([...options.tools].map(normaliseName));
  if (declared.size === 0 || text.trim() === '') return undefined;
  const newId = options.newId ?? defaultId;

  const candidates = [...tagged(text), ...functionTags(text), ...markerToEnd(text), ...fenced(text)];
  if (candidates.length === 0) candidates.push(...bare(text));
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);

  const accepted: Segment[] = [];
  let reached = 0;
  for (const segment of candidates) {
    if (segment.start < reached) continue; // inside a segment already taken
    const valid =
      segment.drafts.length > 0 && segment.drafts.every((d) => declared.has(normaliseName(d.name)));
    if (!valid) continue;
    accepted.push(segment);
    reached = segment.end;
  }
  if (accepted.length === 0) return undefined;

  const calls = accepted.flatMap((s) =>
    s.drafts.map((d) => ({ id: newId(), name: normaliseName(d.name), arguments: JSON.stringify(d.args) })),
  );
  let rest = '';
  let at = 0;
  for (const s of accepted) {
    rest += text.slice(at, s.start);
    at = s.end;
  }
  rest += text.slice(at);
  return { text: rest.replace(/\n{3,}/g, '\n\n').trim(), calls };
}

// ---------------------------------------------------------------------------------------------------------------
// Streaming

const MARKERS = [...TAGS.map((t) => `<${t}>`), '<function=', '[TOOL_CALLS]', '<|python_tag|>'];
const FENCE_LANGUAGES = new Set(['json', 'tool_call', 'tool_calls', 'function_call']);

/** Where text that might become a tool call starts in `buffer`, or -1 when all of it is plain text. */
function holdFrom(buffer: string, atMessageStart: boolean): number {
  if (atMessageStart) {
    const lead = buffer.search(/\S/);
    if (lead !== -1 && (buffer[lead] === '{' || buffer[lead] === '[')) return lead;
  }
  let hold = -1;
  const earliest = (i: number) => {
    if (i !== -1 && (hold === -1 || i < hold)) hold = i;
  };
  for (const marker of MARKERS) earliest(buffer.indexOf(marker));
  let insideBlock = false;
  for (const m of buffer.matchAll(/```([^\n`]*)(\n)?/g)) {
    if (insideBlock) {
      insideBlock = false; // a closing fence
      continue;
    }
    const language = (m[1] ?? '').trim().toLowerCase();
    // An opening line that hasn't ended yet might still name a tool language.
    if (m[2] === undefined || FENCE_LANGUAGES.has(language)) {
      earliest(m.index ?? 0);
      break;
    }
    insideBlock = true;
  }
  // A marker cut off at the end of the buffer, e.g. "<tool_c" or a lone "`".
  const longest = Math.max(...MARKERS.map((m) => m.length), 3);
  for (let i = Math.max(0, buffer.length - longest + 1); i < buffer.length; i++) {
    if (hold !== -1 && i >= hold) break;
    const tail = buffer.slice(i);
    if (MARKERS.some((m) => m.startsWith(tail)) || '```'.startsWith(tail)) {
      earliest(i);
      break;
    }
  }
  return hold;
}

/**
 * Splits streamed text into what can be sent to the client now (`safe`) and what to hold (`held`) until the
 * stream shows whether it is a tool call. Call it with everything not yet sent; at the end of the stream, run
 * recoverToolCalls() on what was held.
 */
export function splitStreamText(buffer: string, atMessageStart: boolean): { safe: string; held: string } {
  const at = holdFrom(buffer, atMessageStart);
  return at === -1 ? { safe: buffer, held: '' } : { safe: buffer.slice(0, at), held: buffer.slice(at) };
}
