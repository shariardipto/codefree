// SPDX-License-Identifier: Apache-2.0
// @codefree/adapters: provider protocol adapters (doc/04-gateway.md). Runtime-neutral; runs in the browser too.
export {
  type AuthSpec,
  buildHttpRequest,
  type CallOptions,
  complete,
  joinUrl,
  listModels,
  type ModelInfo,
  type Protocol,
  type ProviderEndpoint,
  stream,
} from './adapter.js';
export { type Balance, canReadBalance, readBalance } from './balance.js';
export {
  base64ToFloats,
  buildEmbeddingResponse,
  type EmbeddingInput,
  type EmbeddingRequest,
  type EmbeddingResponse,
  embed,
  estimateEmbeddingTokens,
  floatsToBase64,
  inputCount,
  MAX_EMBEDDING_INPUTS,
  parseEmbeddingRequest,
  servesEmbeddings,
} from './embeddings.js';
export {
  classifyFailure,
  needsPaidPlan,
  ProviderError,
  parseDuration,
  providerErrorFromResponse,
  retryAfterFrom,
} from './errors.js';
export {
  buildFimResponse,
  buildFimStream,
  estimateFimTokens,
  FIM_STYLES,
  type FimRequest,
  type FimResponse,
  type FimStyle,
  fillInMiddle,
  parseFimRequest,
} from './fim.js';
export {
  checkMediaRequest,
  MAX_AUDIO_BYTES,
  MEDIA_KINDS,
  MEDIA_PATHS,
  type MediaBody,
  type MediaKind,
  type MediaRequest,
  type MediaResponse,
  sendMedia,
} from './media.js';
export { applyQuirks, isQuirk, QUIRK_NAMES, QUIRKS, type Quirk } from './quirks.js';
