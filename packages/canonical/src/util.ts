// SPDX-License-Identifier: Apache-2.0
import type { CanonicalResponse, ContentPart, FormatId, StreamEvent, Usage } from './types.js';

/** Malformed client or provider payload. Maps to API error `invalid_request` at the gateway. */
export class TranslationError extends Error {
  readonly code = 'invalid_request';
  constructor(message: string) {
    super(message);
    this.name = 'TranslationError';
  }
}

export type Json = Record<string, unknown>;

export const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export function rec(v: unknown, what: string): Json {
  if (!isRecord(v)) throw new TranslationError(`${what} must be an object`);
  return v;
}

export function arr(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new TranslationError(`${what} must be an array`);
  return v;
}

export function str(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new TranslationError(`${what} must be a string`);
  return v;
}

export const optStr = (v: unknown, what: string): string | undefined =>
  v === undefined || v === null ? undefined : str(v, what);

export function optNum(v: unknown, what: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TranslationError(`${what} must be a number`);
  return v;
}

export const optBool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

/** Drop undefined values so built payloads stay minimal and deterministic. */
export function compact<T extends Json>(obj: T): T {
  for (const k of Object.keys(obj)) if (obj[k] === undefined) delete obj[k];
  return obj;
}

/** Collect fields a translator doesn't model, for same-format pass-through. */
export function extras(body: Json, known: ReadonlySet<string>, origin: FormatId) {
  const fields: Json = {};
  for (const [k, v] of Object.entries(body)) if (!known.has(k)) fields[k] = v;
  return Object.keys(fields).length > 0 ? { origin, fields } : undefined;
}

export function sameFormatExtras(
  extra: { origin: FormatId; fields: Json } | undefined,
  format: FormatId,
): Json {
  return extra && extra.origin === format ? extra.fields : {};
}

/** Tool arguments are JSON text; Anthropic wants an object. Keep unparseable text instead of losing it. */
export function argsToObject(args: string): Json {
  if (args.trim() === '') return {};
  try {
    const v: unknown = JSON.parse(args);
    return isRecord(v) ? v : { value: v };
  } catch {
    return { _invalid_json: args };
  }
}

export function objectToArgs(input: unknown): string {
  if (isRecord(input) && typeof input._invalid_json === 'string' && Object.keys(input).length === 1) {
    return input._invalid_json;
  }
  return JSON.stringify(input ?? {});
}

/** data:<media>;base64,<data> ⇄ base64 source. */
export function parseDataUrl(url: string): { mediaType: string; data: string } | undefined {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return m ? { mediaType: m[1] ?? 'application/octet-stream', data: m[2] ?? '' } : undefined;
}

export const toDataUrl = (mediaType: string, data: string) => `data:${mediaType};base64,${data}`;

export const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0 });

/** Reasoning parts are only replayed to the format that produced them (signatures don't transfer). */
export function keepPart(part: ContentPart, format: FormatId): boolean {
  return part.type !== 'reasoning' || part.origin === undefined || part.origin === format;
}

/** Rebuild a full response from canonical stream events (used by tests and the gateway's usage log). */
export function collectStream(events: StreamEvent[]): CanonicalResponse {
  const res: CanonicalResponse = {
    id: '',
    model: '',
    created: 0,
    content: [],
    stopReason: 'end_turn',
    usage: emptyUsage(),
  };
  const blocks = new Map<number, CanonicalResponse['content'][number]>();
  for (const e of events) {
    switch (e.type) {
      case 'start':
        res.id = e.id;
        res.model = e.model;
        res.created = e.created;
        break;
      case 'block_start': {
        const part =
          e.block.type === 'text'
            ? { type: 'text' as const, text: '' }
            : e.block.type === 'reasoning'
              ? {
                  type: 'reasoning' as const,
                  text: '',
                  ...(e.block.itemId ? { itemId: e.block.itemId } : {}),
                  ...(e.block.origin ? { origin: e.block.origin } : {}),
                }
              : { type: 'tool_call' as const, id: e.block.id, name: e.block.name, arguments: '' };
        blocks.set(e.index, part);
        res.content.push(part);
        break;
      }
      case 'text_delta':
      case 'reasoning_delta': {
        const b = blocks.get(e.index);
        if (b && (b.type === 'text' || b.type === 'reasoning')) b.text += e.text;
        break;
      }
      case 'signature_delta': {
        const b = blocks.get(e.index);
        if (b?.type === 'reasoning') b.signature = (b.signature ?? '') + e.signature;
        break;
      }
      case 'reasoning_encrypted': {
        const b = blocks.get(e.index);
        if (b?.type === 'reasoning') b.encrypted = e.data;
        break;
      }
      case 'tool_args_delta': {
        const b = blocks.get(e.index);
        if (b?.type === 'tool_call') b.arguments += e.json;
        break;
      }
      case 'finish':
        res.stopReason = e.stopReason;
        if (e.stopSequence !== undefined) res.stopSequence = e.stopSequence;
        res.usage = e.usage;
        break;
      default:
        break;
    }
  }
  return res;
}
