// SPDX-License-Identifier: Apache-2.0
// @codefree/sync: the settings document every client shares (ADR-042), and the format the CLI seals values in at rest
// (doc/06-crypto.md). REVIEW REQUIRED.
export {
  type ConnectionData,
  type CredentialData,
  decryptItemData,
  encryptItemData,
  ITEM_SCHEMA_VERSION,
  type ItemDataByKind,
  type ItemKeys,
  type ItemKind,
  keyHint,
  type McpServerData,
  type ModelEntry,
} from './items.js';
export { parseKeyFile } from './key-file.js';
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
  type Routing,
  RoutingSchema,
  SETTINGS_FORMAT,
  SETTINGS_MAX_BYTES,
  type Settings,
  type SettingsChange,
  SettingsError,
  type SettingsProblem,
  SettingsSchema,
  type SettingsStore,
  StrategySchema,
  settingsBytes,
  updateSettings,
} from './settings.js';
