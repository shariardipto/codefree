// SPDX-License-Identifier: Apache-2.0
// @codefree/catalog: the signed catalog's format, how it is built and probed, and how clients load and verify it
// (doc/04-gateway.md, catalog). Runtime-neutral (R6).
export { type BuildInput, buildCatalog, type ProviderManifest, serializeCatalog } from './build.js';
export {
  type FreeCheck,
  type FreeCheckStatus,
  type FreeStatus,
  freeStatus,
  matchesId,
  type PricedModel,
  probeFree,
  sizeFromId,
} from './free.js';
export { CATALOG_PUBLIC_KEYS } from './keys.js';
export {
  isDisabled,
  type Liveness,
  type LivenessTarget,
  nextLiveness,
  probeLiveness,
} from './liveness.js';
export {
  CATALOG_MAX_AGE_MS,
  type CachedCatalog,
  type CatalogCacheStore,
  type CatalogProblem,
  catalogProvider,
  type LoadCatalogOptions,
  type LoadedCatalog,
  loadCatalog,
} from './load.js';
export { modelsFromModelsDev } from './models-dev.js';
export {
  CATALOG_FORMAT,
  type Catalog,
  type CatalogModel,
  type CatalogProvider,
  CatalogSchema,
  type FreeLimits,
  FreeLimitsSchema,
  type FreeRule,
  FreeRuleSchema,
  parseCatalog,
  SIZE_CLASSES,
  type SizeClass,
} from './schema.js';
export {
  type FreeList,
  type FreeListProvider,
  freeIdsOf,
  freeListOf,
  MAX_LISTED,
  modelIdsIn,
} from './server-list.js';
export { generateSigningKey, signCatalog, verifyCatalog } from './sign.js';
export {
  PROBE_TOOL,
  probeRequest,
  probeToolCalling,
  type ToolCalling,
  type ToolCallingStatus,
} from './tool-probe.js';
