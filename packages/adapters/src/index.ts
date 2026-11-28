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
export {
  classifyFailure,
  ProviderError,
  parseDuration,
  providerErrorFromResponse,
  retryAfterFrom,
} from './errors.js';
export { applyQuirks, isQuirk, QUIRK_NAMES, QUIRKS, type Quirk } from './quirks.js';
