// SPDX-License-Identifier: Apache-2.0
// Server schema (doc/08-data-api.md). D1 when hosted, a SQLite file in Docker. Migrations are additive only.
import { sql } from 'drizzle-orm';
import { customType, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { session, user } from './auth-schema.js';

export * from './auth-schema.js';

declare const Buffer: { from(data: ArrayBufferLike, offset: number, length: number): Uint8Array } | undefined;

/** Uint8Array column. D1 returns blobs as ArrayBuffer or number[]; better-sqlite3 wants a Buffer. */
const bytes = customType<{ data: Uint8Array; driverData: ArrayBuffer | Uint8Array | number[] }>({
  dataType: () => 'blob',
  fromDriver: (v) =>
    v instanceof Uint8Array ? new Uint8Array(v) : Array.isArray(v) ? Uint8Array.from(v) : new Uint8Array(v),
  toDriver: (v) => (typeof Buffer === 'undefined' ? v : Buffer.from(v.buffer, v.byteOffset, v.byteLength)),
});

export const DEVICE_KINDS = ['web', 'cli', 'vscode', 'desktop'] as const;

/**
 * Each user's settings document (ADR-042): JSON, 8 KB at most, with a version every write must match. A change to a
 * key bumps the version too, so one version says whether anything changed.
 */
export const userSettings = sqliteTable('user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  document: text('document').notNull(),
  version: integer('version').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * Daily usage totals (ADR-043), one row per user per month: by day of the month, then device, the tokens and requests
 * per provider and model, and the latest balance per provider. A device's part of a day is replaced on each upload,
 * so a repeat never counts twice. `version` guards concurrent uploads. Rows older than about 90 days are purged.
 */
export const usageMonth = sqliteTable(
  'usage_month',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** `YYYY-MM`, UTC. */
    month: text('month').notNull(),
    data: text('data').notNull(),
    version: integer('version').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.month] })],
);

/**
 * Provider keys and MCP env values (ADR-041), sealed under KEY_ENCRYPTION_KEY with the user and `ref` bound in
 * (packages/crypto keyring.ts). `ref` is a connection id or `mcp:<server>:<NAME>`; `hint` is the last four characters.
 */
export const providerKey = sqliteTable(
  'provider_key',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    ref: text('ref').notNull(),
    sealed: text('sealed').notNull(),
    hint: text('hint').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.ref] })],
);

export const device = sqliteTable(
  'device',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: DEVICE_KINDS }).notNull(),
    name: text('name').notNull(),
    platform: text('platform'),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    revokedAt: integer('revoked_at'),
  },
  (t) => [index('device_user_idx').on(t.userId)],
);

export const connectCode = sqliteTable(
  'connect_code',
  {
    codeHash: text('code_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    challenge: text('challenge').notNull(),
    state: text('state').notNull(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
  },
  (t) => [index('connect_code_expires_idx').on(t.expiresAt)],
);

export const vaultKey = sqliteTable('vault_key', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  keyVersion: integer('key_version').notNull(),
  /** JSON KdfParams (alg, m, t, p, salt). */
  kdf: text('kdf', { mode: 'json' }).notNull(),
  /** base64url wraps (doc/06-crypto.md). */
  wrapPassphrase: text('wrap_passphrase').notNull(),
  wrapRecovery: text('wrap_recovery').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const syncItem = sqliteTable(
  'sync_item',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    itemId: text('item_id').notNull(),
    rev: integer('rev').notNull(),
    /** Client timestamp (ms) used for last-write-wins. */
    updatedAt: integer('updated_at').notNull(),
    deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
    size: integer('size').notNull(),
    /** Null for tombstones. At most 16 KB. */
    ciphertext: bytes('ciphertext'),
    deviceId: text('device_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemId] }), index('sync_item_user_rev_idx').on(t.userId, t.rev)],
);

export const syncCounter = sqliteTable('sync_counter', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  rev: integer('rev').notNull().default(0),
  items: integer('items').notNull().default(0),
  bytes: integer('bytes').notNull().default(0),
  /** Tombstones up to this rev were purged; a client syncing from an older rev must resync from 0. */
  purgedRev: integer('purged_rev').notNull().default(0),
  /** Pushes in the current hour (doc/05, quotas). Kept on this row because every push writes it anyway. */
  pushWindowStart: integer('push_window_start').notNull().default(0),
  pushes: integer('pushes').notNull().default(0),
});

/**
 * Exact counters for rare or already-written events (doc/05, quotas): sign-ups per IP per day, pushes per user per
 * hour. `key` never holds a raw IP (it is an HMAC). Frequent reads use the platform rate limiter instead.
 */
export const rateCounter = sqliteTable(
  'rate_counter',
  {
    key: text('key').notNull(),
    windowStart: integer('window_start').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index('rate_counter_window_idx').on(t.windowStart),
  ],
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    deviceId: text('device_id'),
    createdAt: integer('created_at').notNull(),
    /** JSON, never secrets. */
    meta: text('meta', { mode: 'json' }),
  },
  (t) => [
    index('audit_log_user_created_idx').on(t.userId, t.createdAt),
    index('audit_log_created_idx').on(t.createdAt),
  ],
);

/** Rows older than this are purged by the daily housekeeping job. */
export const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const nowMs = sql<number>`(cast(unixepoch('subsec') * 1000 as integer))`;
