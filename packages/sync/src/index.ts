// SPDX-License-Identifier: Apache-2.0
// @codefree/sync: the wire format, the conflict rule and the client engine (REVIEW REQUIRED).
// The hosted side is in @codefree/sync/server.
export {
  BACKOFF_MAX_MS,
  BACKOFF_MIN_MS,
  fromWire,
  type LocalRecord,
  PUSH_DEBOUNCE_MS,
  SyncEngine,
  type SyncEngineOptions,
  type SyncStatus,
  type SyncStore,
  type SyncTransport,
  systemTimers,
  type Timers,
  TransportError,
} from './client/engine.js';
export { HttpSyncTransport, type HttpSyncTransportOptions } from './client/http.js';
export { IndexedDbSyncStore } from './client/idb-store.js';
export { LiveClient, type LiveClientOptions, type LiveSocket } from './client/live.js';
export { MemorySyncStore } from './client/memory-store.js';
export { PRIMED_MAX_AGE_MS, type PrimedPull, primeFirstPull } from './client/primed.js';
export { SqliteSyncStore } from './client/sqlite-store.js';
export { newerThan, type Versioned } from './conflict.js';
export {
  type AliasData,
  type ConnectionData,
  type CredentialData,
  decryptItemData,
  encryptItemData,
  ITEM_KINDS,
  ITEM_SCHEMA_VERSION,
  type ItemDataByKind,
  type ItemKeys,
  type ItemKind,
  keyHint,
  type McpServerData,
  type ModelEntry,
  type ProfileData,
} from './items.js';
export {
  type Alias,
  AliasSchema,
  applyChange,
  type Connection,
  ConnectionSchema,
  checkSettings,
  emptySettings,
  type McpServer,
  McpServerSchema,
  type PreferenceValue,
  type Profile,
  ProfileSchema,
  SETTINGS_FORMAT,
  SETTINGS_MAX_BYTES,
  type Settings,
  type SettingsChange,
  SettingsError,
  type SettingsProblem,
  SettingsSchema,
  type SettingsStore,
  settingsBytes,
  updateSettings,
} from './settings.js';
export {
  LiveMessage,
  PullResponse,
  PushItem,
  PushRequest,
  PushResponse,
  PushResult,
  WireItem,
} from './wire.js';
