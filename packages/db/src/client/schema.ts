// SPDX-License-Identifier: Apache-2.0
// Client schema (doc/08-data-api.md, client tables): a local SQLite file (bun:sqlite in the CLI). The web app keeps
// the same rows in IndexedDB (idb.ts). Migrations are additive only.
//
// Two layers:
//  - sync_record + outbox: what the sync engine moves. Ciphertext only; the item kind is inside it.
//  - connection, credential, profile, …: the readable projection, rebuilt from records once the vault is unlocked.
//    Credential secrets are encrypted at rest here too (vault key, or the local master key in local mode).
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** Key/value settings of this install: device_id, server_url, user_id, last_rev, vault state. */
export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
});

export const syncRecord = sqliteTable('sync_record', {
  itemId: text('item_id').primaryKey(),
  updatedAt: integer('updated_at').notNull(),
  deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  /** base64url, exactly as synced; null for deletions. */
  ciphertext: text('ciphertext'),
  deviceId: text('device_id').notNull(),
});

/** Local changes not yet acknowledged by the server, in the order they were made. */
export const outbox = sqliteTable(
  'outbox',
  {
    itemId: text('item_id')
      .primaryKey()
      .references(() => syncRecord.itemId, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
  },
  (t) => [index('outbox_seq_idx').on(t.seq)],
);

export const connection = sqliteTable('connection', {
  /** The sync item id. */
  id: text('id').primaryKey(),
  /** A registry provider id, or null for a custom endpoint. */
  providerId: text('provider_id'),
  baseUrl: text('base_url'),
  label: text('label').notNull(),
  enabledModels: text('enabled_models', { mode: 'json' }).$type<string[]>().notNull(),
  /** The last model discovery result. */
  discovery: text('discovery', { mode: 'json' }),
  health: text('health', { mode: 'json' }),
  updatedAt: integer('updated_at').notNull(),
});

export const KEY_SOURCES = ['vault', 'local'] as const;

export const credential = sqliteTable(
  'credential',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
    /** The secret, AES-GCM-encrypted with the key named by `keySource` (doc/06). Never plaintext. */
    secretEnc: text('secret_enc').notNull(),
    keySource: text('key_source', { enum: KEY_SOURCES }).notNull(),
    /** The last 4 characters, for display. */
    hint: text('hint'),
    health: text('health', { mode: 'json' }),
    monthlyBudgetUsd: real('monthly_budget_usd'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('credential_connection_idx').on(t.connectionId)],
);

export const PROFILE_MODES = ['pinned', 'auto'] as const;

export const profile = sqliteTable('profile', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  mode: text('mode', { enum: PROFILE_MODES }).notNull(),
  /** A strategy name or custom weights (gateway-core Strategy). */
  strategy: text('strategy', { mode: 'json' }),
  /** Filters: private only, budget, minimum context, … */
  filters: text('filters', { mode: 'json' }),
  updatedAt: integer('updated_at').notNull(),
});

export const profileModel = sqliteTable(
  'profile_model',
  {
    profileId: text('profile_id')
      .notNull()
      .references(() => profile.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    /** A connection, or null for "any connection that serves this model". */
    connectionId: text('connection_id'),
    model: text('model').notNull(),
    weight: real('weight'),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.position] })],
);

export const ALIAS_TARGETS = ['profile', 'model'] as const;

export const modelAlias = sqliteTable('model_alias', {
  name: text('name').primaryKey(),
  targetKind: text('target_kind', { enum: ALIAS_TARGETS }).notNull(),
  target: text('target').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const SETTING_SCOPES = ['routing', 'agent', 'client'] as const;

export const setting = sqliteTable('setting', {
  key: text('key').primaryKey(),
  scope: text('scope', { enum: SETTING_SCOPES }).notNull(),
  value: text('value', { mode: 'json' }).notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** MCP server configs, without machine paths (those stay local). */
export const mcpServer = sqliteTable('mcp_server', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  config: text('config', { mode: 'json' }).notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** This device's approval of an MCP server (ADR-027): the fingerprint of the config it approved. Local only. */
export const mcpApproval = sqliteTable('mcp_approval', {
  serverId: text('server_id').primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  approvedAt: integer('approved_at').notNull(),
});

/**
 * Provider, tool and MCP server manifests added on this device (`codefree registry add`; ADR-038), as parsed and
 * checked against the registry's schema. Local only: never synced.
 */
export const localManifest = sqliteTable(
  'local_manifest',
  {
    kind: text('kind').$type<'provider' | 'tool' | 'mcp'>().notNull(),
    id: text('id').notNull(),
    data: text('data', { mode: 'json' }).notNull(),
    addedAt: integer('added_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.id] })],
);

/**
 * This device's approval of a local tool manifest: a fingerprint of the config file `setup` writes and the command
 * `launch` runs. Local only.
 */
export const localToolApproval = sqliteTable('local_tool_approval', {
  toolId: text('tool_id').primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  approvedAt: integer('approved_at').notNull(),
});

/** Tokens for local tools (`cfk_…`). Only the hash is stored. Local only. */
export const localToken = sqliteTable('local_token', {
  hash: text('hash').primaryKey(),
  tool: text('tool').notNull(),
  profile: text('profile'),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at'),
  lastUsedAt: integer('last_used_at'),
  revokedAt: integer('revoked_at'),
  /** A paired web page's token works only from this origin (`codefree gateway pair`). */
  origin: text('origin'),
});

/** The router's health snapshot (gateway-core HealthSnapshot). Local only. */
export const routerState = sqliteTable('router_state', {
  id: text('id').primaryKey(),
  snapshot: text('snapshot', { mode: 'json' }).notNull(),
  savedAt: integer('saved_at').notNull(),
});

/** One row per attempt. Never prompt text. Local only. */
export const usageLog = sqliteTable(
  'usage_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: integer('at').notNull(),
    tool: text('tool'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: real('cost_usd'),
    latencyMs: integer('latency_ms'),
    /** A FailureKind, or null on success. */
    errorKind: text('error_kind'),
  },
  (t) => [index('usage_log_at_idx').on(t.at)],
);

export const catalogCache = sqliteTable('catalog_cache', {
  id: text('id').primaryKey(),
  etag: text('etag'),
  /** catalog.json exactly as served; checked against `signature` every time it is read (doc/04, catalog). */
  body: text('body').notNull(),
  signature: text('signature').notNull().default(''),
  fetchedAt: integer('fetched_at').notNull(),
});

/** CLI chat history. Local only. */
export const chat = sqliteTable('chat', {
  id: text('id').primaryKey(),
  title: text('title'),
  profile: text('profile'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const chatMessage = sqliteTable(
  'chat_message',
  {
    id: text('id').primaryKey(),
    chatId: text('chat_id')
      .notNull()
      .references(() => chat.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['system', 'user', 'assistant', 'tool'] }).notNull(),
    content: text('content', { mode: 'json' }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('chat_message_chat_idx').on(t.chatId, t.createdAt)],
);

/** The coding agent's sessions (doc/07-clients.md, AgentEngine). Local only. */
export const agentSession = sqliteTable('agent_session', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  /** The workspace root, as given. */
  workspace: text('workspace').notNull(),
  mode: text('mode', { enum: ['ask', 'auto', 'plan'] }).notNull(),
  model: text('model').notNull(),
  state: text('state', { enum: ['idle', 'running', 'waiting', 'done'] }).notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** Every event of a session, in order: the AgentEvent as JSON. */
export const agentEvent = sqliteTable(
  'agent_event',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => agentSession.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    event: text('event', { mode: 'json' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.seq] })],
);
