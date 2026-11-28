// SPDX-License-Identifier: Apache-2.0
// @codefree/canonical: canonical message schema and wire-format translators (doc/04-gateway.md).
import { anthropicMessages } from './anthropic.js';
import { openaiChat } from './openai-chat.js';
import { openaiResponses } from './responses.js';
import type { FormatId, WireFormat } from './types.js';

export { anthropicMessages, DEFAULT_MAX_TOKENS } from './anthropic.js';
export { openaiChat } from './openai-chat.js';
export { openaiResponses } from './responses.js';
export { formatSse, jsonEvent, SSE_KEEPALIVE, SseParser } from './sse.js';
export type * from './types.js';
export { collectStream, TranslationError } from './util.js';

export const FORMATS: Readonly<Record<FormatId, WireFormat>> = {
  'openai-chat': openaiChat,
  'openai-responses': openaiResponses,
  'anthropic-messages': anthropicMessages,
};

export const FORMAT_IDS = Object.keys(FORMATS) as FormatId[];
