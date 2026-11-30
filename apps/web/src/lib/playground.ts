// SPDX-License-Identifier: Apache-2.0
// The Playground's calls (doc/07-clients.md, Playground): the key is decrypted in memory, the call is built with
// packages/adapters, and it goes straight from the browser to the provider (R1). History stays in IndexedDB,
// encrypted with the vault key, and is never synced.
import {
  type AuthSpec,
  buildHttpRequest,
  type ProviderEndpoint,
  ProviderError,
  stream,
} from '@codefree/adapters';
import type { CanonicalRequest } from '@codefree/canonical';
import { decryptItem, encryptItem, fromBase64Url, toBase64Url } from '@codefree/crypto';
import type { ItemKeys } from '@codefree/sync';
import type { CatalogProvider } from './catalog.js';
import { clientIdb } from './store.js';

export interface Settings {
  system: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  stop: string[];
}

export interface Stats {
  ttftMs: number | null;
  totalMs: number;
  inputTokens?: number;
  outputTokens?: number;
  stopReason?: string;
}

/** An image the user attached: kept as base64, sent as an image part, saved in the encrypted history. */
export interface Attachment {
  name: string;
  mediaType: string;
  /** Base64, without the data: prefix. */
  data: string;
  size: number;
}

/** The image types every vision API takes. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
/** Per image: the smallest limit among the providers (5 MB). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES = 4;

export class AttachError extends Error {
  override readonly name = 'AttachError';
}

/** Reads a picked, pasted or dropped file as an attachment, or says why it can't be one. */
export async function readImage(file: Blob & { name?: string }): Promise<Attachment> {
  const name = file.name || 'image';
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type))
    throw new AttachError(`${name} isn't a PNG, JPEG, WebP or GIF image.`);
  if (file.size > MAX_IMAGE_BYTES) throw new AttachError(`${name} is larger than 5 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { name, mediaType: file.type, data: btoa(binary), size: file.size };
}

/** For showing an attachment: a data: URL, which the CSP's img-src allows. */
export const imageUrl = (a: Attachment) => `data:${a.mediaType};base64,${a.data}`;

/** Where a chat's calls go: one connection, called directly, or the paired local gateway. */
export interface Source {
  id: string;
  label: string;
  models: ReadonlyArray<{ id: string; vision?: boolean }>;
  endpoint: ProviderEndpoint;
  secret?: string;
}

/** Compare: one prompt to two or three models at once, each with its own conversation. */
export const MAX_LANES = 3;

export interface CompareLane {
  connectionId: string;
  model: string;
  turns: Turn[];
}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
  /** A user turn's images. */
  images?: Attachment[];
  reasoning?: string;
  stats?: Stats;
  error?: string;
}

/** Where a connection's calls go, with the headers its provider needs in a browser (doc/04, the browser field). */
export function endpointOf(provider: CatalogProvider, baseUrl?: string): ProviderEndpoint {
  const auth: AuthSpec =
    provider.auth.type === 'header' || provider.auth.type === 'query'
      ? { type: provider.auth.type, name: provider.auth.name ?? '' }
      : provider.auth.type === 'none'
        ? { type: 'none' }
        : { type: 'bearer' };
  return {
    protocol: provider.protocol as ProviderEndpoint['protocol'],
    baseUrl: baseUrl ?? provider.base_url,
    auth,
    ...(provider.browser?.extra_headers ? { headers: provider.browser.extra_headers } : {}),
    ...(provider.quirks.length > 0 ? { quirks: provider.quirks as ProviderEndpoint['quirks'] } : {}),
  };
}

export function toRequest(model: string, settings: Settings, turns: readonly Turn[]): CanonicalRequest {
  return {
    model,
    system: settings.system.trim() ? [{ type: 'text', text: settings.system }] : [],
    messages: turns
      .filter((t) => !t.error)
      .map((t) => ({
        role: t.role,
        content: [
          ...(t.images ?? []).map((image) => ({
            type: 'image' as const,
            source: { kind: 'base64' as const, mediaType: image.mediaType, data: image.data },
          })),
          ...(t.text || !t.images?.length ? [{ type: 'text' as const, text: t.text }] : []),
        ],
      })),
    ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
    ...(settings.topP !== undefined ? { topP: settings.topP } : {}),
    ...(settings.maxTokens !== undefined ? { maxOutputTokens: settings.maxTokens } : {}),
    ...(settings.stop.length > 0 ? { stop: settings.stop } : {}),
    stream: true,
    streamUsage: true,
  };
}

/** Streams one answer. Never throws: failures and Stop come back as `error`. */
export async function runTurn(
  endpoint: ProviderEndpoint,
  apiKey: string | undefined,
  request: CanonicalRequest,
  signal: AbortSignal,
  onDelta: (text: string, reasoning: string) => void,
): Promise<Turn> {
  const started = performance.now();
  let first: number | null = null;
  let text = '';
  let reasoning = '';
  let error: string | undefined;
  let usage: { inputTokens?: number; outputTokens?: number; stopReason?: string } = {};
  try {
    for await (const event of stream(endpoint, request, { ...(apiKey ? { apiKey } : {}), signal })) {
      if (event.type === 'text_delta') {
        first ??= performance.now();
        text += event.text;
        onDelta(text, reasoning);
      } else if (event.type === 'reasoning_delta') {
        first ??= performance.now();
        reasoning += event.text;
        onDelta(text, reasoning);
      } else if (event.type === 'finish') {
        usage = {
          inputTokens: event.usage.inputTokens,
          outputTokens: event.usage.outputTokens,
          stopReason: event.stopReason,
        };
      } else if (event.type === 'error') {
        error = event.error.message;
      }
    }
  } catch (e) {
    error = signal.aborted
      ? 'Stopped.'
      : e instanceof ProviderError || e instanceof Error
        ? e.message
        : String(e);
  }
  return {
    role: 'assistant',
    text,
    ...(reasoning ? { reasoning } : {}),
    stats: {
      ttftMs: first === null ? null : first - started,
      totalMs: performance.now() - started,
      ...usage,
    },
    ...(error ? { error } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Copy as code. The key is never in the output: it reads CODEFREE_API_KEY from the environment.

const PLACEHOLDER = 'CODEFREE-KEY-PLACEHOLDER';
const ENV = 'CODEFREE_API_KEY';

export type CodeKind = 'curl' | 'javascript' | 'python';

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export async function asCode(
  kind: CodeKind,
  endpoint: ProviderEndpoint,
  request: CanonicalRequest,
): Promise<string> {
  const built = buildHttpRequest(endpoint, request, { apiKey: PLACEHOLDER });
  const body = JSON.parse(await built.text()) as unknown;
  const headers = [...built.headers.entries()].filter(([name]) => name !== 'accept');
  const url = built.url;
  const hasKey = url.includes(PLACEHOLDER) || headers.some(([, v]) => v.includes(PLACEHOLDER));
  const json = JSON.stringify(body, null, 2);

  if (kind === 'curl') {
    const swap = (s: string) => s.replace(PLACEHOLDER, `$${ENV}`);
    const lines = [
      `curl -N "${swap(url)}"`,
      ...headers.map(([n, v]) => `  -H "${n}: ${swap(v)}"`),
      `  -d ${shellQuote(JSON.stringify(body))}`,
    ];
    return lines.join(' \\\n');
  }
  if (kind === 'javascript') {
    const swap = (s: string) =>
      s.includes(PLACEHOLDER) ? `\`${s.replace(PLACEHOLDER, `\${process.env.${ENV}}`)}\`` : JSON.stringify(s);
    return [
      `const res = await fetch(${swap(url)}, {`,
      `  method: 'POST',`,
      `  headers: {`,
      ...headers.map(([n, v]) => `    ${JSON.stringify(n)}: ${swap(v)},`),
      `  },`,
      `  body: JSON.stringify(${json.replace(/\n/g, '\n  ')}),`,
      `});`,
      `for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) process.stdout.write(chunk);`,
    ].join('\n');
  }
  // Python: an f-string whose braces use single quotes, which works on every Python 3.
  const swap = (s: string) =>
    s.includes(PLACEHOLDER)
      ? `f${JSON.stringify(s).replace(PLACEHOLDER, `{os.environ['${ENV}']}`)}`
      : JSON.stringify(s);
  return [
    ...(hasKey ? ['import os'] : []),
    'import json',
    'import requests',
    '',
    `body = json.loads(${JSON.stringify(JSON.stringify(body))})`,
    'response = requests.post(',
    `    ${swap(url)},`,
    '    headers={',
    ...headers.map(([n, v]) => `        ${JSON.stringify(n)}: ${swap(v)},`),
    '    },',
    '    json=body,',
    '    stream=True,',
    ')',
    'for line in response.iter_lines():',
    '    print(line.decode())',
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// History: this browser only, encrypted with the vault key.

export interface SavedChat {
  id: string;
  createdAt: number;
  title: string;
  connectionId: string;
  model: string;
  settings: Settings;
  /** A plain chat's turns; for a compare, the first lane's. */
  turns: Turn[];
  /** Set for a compare: every lane, in order. */
  compare?: CompareLane[];
}

const ctx = (keys: ItemKeys, id: string) => ({
  userId: keys.userId,
  itemId: id,
  keyVersion: keys.keyVersion,
});

export async function saveChat(keys: ItemKeys, chat: SavedChat): Promise<void> {
  const sealed = await encryptItem(keys.key, ctx(keys, chat.id), {
    kind: 'playground_chat',
    schema_version: 1,
    data: chat,
  });
  await (await clientIdb()).put('playground_history', {
    id: chat.id,
    createdAt: chat.createdAt,
    ciphertext: toBase64Url(sealed),
  });
}

export async function listChats(keys: ItemKeys): Promise<SavedChat[]> {
  const rows = await (await clientIdb()).list('playground_history');
  const chats: SavedChat[] = [];
  for (const row of rows) {
    try {
      const item = await decryptItem(keys.key, ctx(keys, row.id), fromBase64Url(row.ciphertext));
      chats.push(item.data as SavedChat);
    } catch {
      // Saved under another vault key.
    }
  }
  return chats.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteChat(id: string): Promise<void> {
  await (await clientIdb()).delete('playground_history', id);
}
