// SPDX-License-Identifier: Apache-2.0
// Canonical request/response/stream model: a superset of OpenAI Chat, OpenAI Responses and Anthropic
// Messages (doc/04-gateway.md, canonical schema). N formats need N translators instead of N x N.

export type FormatId = 'openai-chat' | 'openai-responses' | 'anthropic-messages';

export interface CacheHint {
  type: 'ephemeral';
  ttl?: string;
}

export type MediaSource =
  | { kind: 'url'; url: string }
  | { kind: 'base64'; mediaType: string; data: string }
  | { kind: 'file_id'; fileId: string };

export interface TextPart {
  type: 'text';
  text: string;
  cache?: CacheHint;
  /** Provider citations/annotations, kept opaque and only re-emitted to the format they came from. */
  citations?: { origin: FormatId; data: unknown[] };
}
export interface ImagePart {
  type: 'image';
  source: MediaSource;
  detail?: 'auto' | 'low' | 'high';
  cache?: CacheHint;
}
export interface AudioPart {
  type: 'audio';
  data: string;
  format: string;
}
export interface FilePart {
  type: 'file';
  source: MediaSource;
  filename?: string;
  cache?: CacheHint;
}
export interface ToolCallPart {
  type: 'tool_call';
  id: string;
  name: string;
  /** JSON text exactly as produced; never re-serialised, so nothing is lost between formats. */
  arguments: string;
}
export interface ToolResultPart {
  type: 'tool_result';
  toolCallId: string;
  content: Array<TextPart | ImagePart>;
  isError?: boolean;
}
export interface ReasoningPart {
  type: 'reasoning';
  text: string;
  /** Anthropic thinking signature. */
  signature?: string;
  /** Opaque provider reasoning (Anthropic redacted_thinking data, OpenAI encrypted_content). */
  encrypted?: string;
  /** Responses reasoning item id. */
  itemId?: string;
  /** Reasoning is only replayed to the format that produced it (signatures don't transfer). */
  origin?: FormatId;
}

export type ContentPart =
  | TextPart
  | ImagePart
  | AudioPart
  | FilePart
  | ToolCallPart
  | ToolResultPart
  | ReasoningPart;

export interface CanonicalMessage {
  role: 'user' | 'assistant' | 'tool';
  content: ContentPart[];
  name?: string;
}

export interface ToolDefinition {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
  strict?: boolean;
  cache?: CacheHint;
}

export type ToolChoice = 'auto' | 'none' | 'required' | { name: string };

export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | {
      type: 'json_schema';
      name: string;
      schema: Record<string, unknown>;
      strict?: boolean;
      description?: string;
    };

export interface CanonicalRequest {
  model: string;
  /** System/developer instructions, in order. */
  system: TextPart[];
  messages: CanonicalMessage[];
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
  parallelToolCalls?: boolean;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  stop?: string[];
  seed?: number;
  responseFormat?: ResponseFormat;
  reasoning?: { effort?: string; budgetTokens?: number; summary?: string; enabled?: boolean };
  stream: boolean;
  /** OpenAI Chat `stream_options.include_usage`. */
  streamUsage?: boolean;
  user?: string;
  metadata?: Record<string, string>;
  /** Fields this translator doesn't model, re-emitted only when building the same format (pass-through). */
  extra?: { origin: FormatId; fields: Record<string, unknown> };
}

export interface Usage {
  /** Total prompt tokens, including cached and cache-creation tokens (OpenAI semantics). */
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  reasoningTokens?: number;
}

export type StopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'stop_sequence'
  | 'tool_use'
  | 'content_filter'
  | 'pause_turn'
  | 'refusal';

export interface CanonicalResponse {
  id: string;
  model: string;
  created: number;
  content: Array<TextPart | ToolCallPart | ReasoningPart>;
  stopReason: StopReason;
  stopSequence?: string;
  usage: Usage;
}

export type BlockStart =
  | { type: 'text' }
  | { type: 'reasoning'; itemId?: string; origin?: FormatId }
  | { type: 'tool_call'; id: string; name: string };

export type StreamEvent =
  | { type: 'start'; id: string; model: string; created: number; usage?: Partial<Usage> }
  | { type: 'block_start'; index: number; block: BlockStart }
  | { type: 'text_delta'; index: number; text: string }
  | { type: 'reasoning_delta'; index: number; text: string }
  | { type: 'signature_delta'; index: number; signature: string }
  | { type: 'reasoning_encrypted'; index: number; data: string }
  | { type: 'tool_args_delta'; index: number; json: string }
  | { type: 'block_stop'; index: number }
  | { type: 'finish'; stopReason: StopReason; stopSequence?: string; usage: Usage }
  | { type: 'error'; error: { type: string; message: string } };

export interface SseEvent {
  event?: string;
  data: string;
}

export interface StreamRenderOptions {
  /** OpenAI Chat: emit the trailing usage chunk (stream_options.include_usage). */
  includeUsage?: boolean;
}

export interface WireFormat {
  id: FormatId;
  parseRequest(body: unknown): CanonicalRequest;
  buildRequest(req: CanonicalRequest): Record<string, unknown>;
  parseResponse(body: unknown): CanonicalResponse;
  buildResponse(res: CanonicalResponse): Record<string, unknown>;
  /** Stateful: feed provider SSE events in order, get canonical events. */
  createStreamParser(): (event: SseEvent) => StreamEvent[];
  /** Stateful: feed canonical events in order, get client SSE events. */
  createStreamRenderer(options?: StreamRenderOptions): (event: StreamEvent) => SseEvent[];
}
