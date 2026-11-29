// SPDX-License-Identifier: Apache-2.0
// Synced items (doc/05-accounts-sync.md, sync) and the readable projection built from them.
// Every change is an end-to-end-encrypted record in sync_record (pending until pushed). The projection tables are
// rebuilt from records whenever the vault is unlocked; a credential row keeps its item's ciphertext as `secretEnc`,
// so a secret is only ever decrypted in memory, for one call.
import { decryptItem, encryptItem, fromBase64Url, toBase64Url } from '@codefree/crypto';
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import { SqliteSyncStore } from '@codefree/sync';
import { eq } from 'drizzle-orm';
import { setMeta } from './local.js';
import type { ItemKeys } from './vault.js';

export const SCHEMA_VERSION = 1;

export interface ModelEntry {
  id: string;
  context_window: number;
  tools?: boolean;
  vision?: boolean;
  /** Facts guessed until the catalog (P1-11) knows the model. */
  assumed?: boolean;
}

export interface ConnectionData {
  /** A provider id from the registry, or `custom`. */
  provider: string;
  label: string;
  /** Overrides the registry URL; required for custom endpoints. */
  base_url?: string;
  models: ModelEntry[];
  /** A server on this machine or network: the URL guard allows private addresses for it. */
  local?: boolean;
}
export interface CredentialData {
  connection_id: string;
  secret: string;
  hint: string;
}
export interface ProfileData {
  name: string;
  mode: 'pinned' | 'auto';
  strategy?: unknown;
  filters?: Record<string, unknown>;
  models: Array<{ model: string; connection_id?: string | null }>;
}
export interface AliasData {
  name: string;
  target_kind: 'profile' | 'model';
  target: string;
}

export interface ItemDataByKind {
  connection: ConnectionData;
  credential: CredentialData;
  profile: ProfileData;
  alias: AliasData;
}
export type ItemKind = keyof ItemDataByKind;

const context = (keys: ItemKeys, itemId: string) => ({
  userId: keys.userId,
  itemId,
  keyVersion: keys.keyVersion,
});

export async function encryptData<K extends ItemKind>(
  keys: ItemKeys,
  itemId: string,
  kind: K,
  data: ItemDataByKind[K],
): Promise<string> {
  return toBase64Url(
    await encryptItem(keys.key, context(keys, itemId), { kind, schema_version: SCHEMA_VERSION, data }),
  );
}

export async function decryptData(keys: ItemKeys, itemId: string, ciphertext: string) {
  return decryptItem(keys.key, context(keys, itemId), fromBase64Url(ciphertext));
}

/** Writes (or replaces) an item: a pending record for sync, plus its projection row. */
export async function writeItem<K extends ItemKind>(
  db: ClientDb,
  keys: ItemKeys,
  deviceId: string,
  kind: K,
  data: ItemDataByKind[K],
  options: { itemId?: string; now: number },
): Promise<string> {
  const itemId = options.itemId ?? crypto.randomUUID();
  const ciphertext = await encryptData(keys, itemId, kind, data);
  await new SqliteSyncStore(db).put(
    { item_id: itemId, updated_at: options.now, deleted: false, ciphertext, device_id: deviceId },
    true,
  );
  if (keys.source === 'local') await setMeta(db, 'mode', 'local'); // there is something to merge at sign-in
  await project(db, itemId, kind, data, ciphertext, keys.source, options.now);
  return itemId;
}

/**
 * Deletes an item: a pending tombstone for sync, and its projection row (aliases: remove the row by name).
 * In local mode nothing is ever pushed, so the record just goes.
 */
export async function deleteItem(
  db: ClientDb,
  deviceId: string,
  itemId: string,
  now: number,
  local = false,
): Promise<void> {
  if (local) await removeRecords(db, [itemId]);
  else {
    await new SqliteSyncStore(db).put(
      { item_id: itemId, updated_at: now, deleted: true, ciphertext: null, device_id: deviceId },
      true,
    );
  }
  await unproject(db, itemId);
}

/** Drops records outright, with no tombstone: for items the server never had. */
export async function removeRecords(db: ClientDb, itemIds: readonly string[]): Promise<void> {
  for (const itemId of itemIds) {
    await db.delete(c.outbox).where(eq(c.outbox.itemId, itemId));
    await db.delete(c.syncRecord).where(eq(c.syncRecord.itemId, itemId));
  }
}

async function unproject(db: ClientDb, itemId: string): Promise<void> {
  await db.delete(c.connection).where(eq(c.connection.id, itemId));
  await db.delete(c.credential).where(eq(c.credential.id, itemId));
  await db.delete(c.profile).where(eq(c.profile.id, itemId));
}

async function project(
  db: ClientDb,
  itemId: string,
  kind: ItemKind,
  data: unknown,
  ciphertext: string,
  keySource: ItemKeys['source'],
  now: number,
): Promise<void> {
  if (kind === 'connection') {
    const d = data as ConnectionData;
    const row = {
      id: itemId,
      providerId: d.provider,
      baseUrl: d.base_url ?? null,
      label: d.label,
      enabledModels: d.models.map((m) => m.id),
      discovery: { models: d.models, local: d.local ?? false },
      health: null,
      updatedAt: now,
    };
    await db.insert(c.connection).values(row).onConflictDoUpdate({ target: c.connection.id, set: row });
  } else if (kind === 'credential') {
    const d = data as CredentialData;
    const row = {
      id: itemId,
      connectionId: d.connection_id,
      secretEnc: ciphertext,
      keySource,
      hint: d.hint,
      updatedAt: now,
    };
    await db.insert(c.credential).values(row).onConflictDoUpdate({ target: c.credential.id, set: row });
  } else if (kind === 'profile') {
    const d = data as ProfileData;
    const row = {
      id: itemId,
      name: d.name,
      mode: d.mode,
      strategy: d.strategy ?? null,
      filters: d.filters ?? null,
      updatedAt: now,
    };
    await db.insert(c.profile).values(row).onConflictDoUpdate({ target: c.profile.id, set: row });
    await db.delete(c.profileModel).where(eq(c.profileModel.profileId, itemId));
    if (d.models.length > 0) {
      await db.insert(c.profileModel).values(
        d.models.map((m, position) => ({
          profileId: itemId,
          position,
          connectionId: m.connection_id ?? null,
          model: m.model,
        })),
      );
    }
  } else if (kind === 'alias') {
    const d = data as AliasData;
    const row = { name: d.name, targetKind: d.target_kind, target: d.target, updatedAt: now };
    await db.insert(c.modelAlias).values(row).onConflictDoUpdate({ target: c.modelAlias.name, set: row });
  }
}

/**
 * Rebuilds the projection from every synced record. Connections go first, so credentials can reference them.
 * Records that don't decrypt (another key version) are counted, not fatal.
 */
export async function rebuildProjection(
  db: ClientDb,
  keys: ItemKeys,
): Promise<{ items: number; unreadable: number }> {
  const records = await db.select().from(c.syncRecord);
  await db.delete(c.credential);
  await db.delete(c.connection);
  await db.delete(c.profileModel);
  await db.delete(c.profile);
  await db.delete(c.modelAlias);
  const decoded: Array<{
    itemId: string;
    kind: ItemKind;
    data: unknown;
    ciphertext: string;
    updatedAt: number;
  }> = [];
  let unreadable = 0;
  for (const record of records) {
    if (record.deleted || !record.ciphertext) continue;
    try {
      const item = await decryptData(keys, record.itemId, record.ciphertext);
      decoded.push({
        itemId: record.itemId,
        kind: item.kind as ItemKind,
        data: item.data,
        ciphertext: record.ciphertext,
        updatedAt: record.updatedAt,
      });
    } catch {
      unreadable += 1;
    }
  }
  const order: ItemKind[] = ['connection', 'credential', 'profile', 'alias'];
  decoded.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  for (const item of decoded) {
    if (item.kind === 'credential') {
      const exists = await db
        .select({ id: c.connection.id })
        .from(c.connection)
        .where(eq(c.connection.id, (item.data as CredentialData).connection_id));
      if (exists.length === 0) continue; // its connection was deleted
    }
    await project(db, item.itemId, item.kind, item.data, item.ciphertext, keys.source, item.updatedAt);
  }
  return { items: decoded.length, unreadable };
}

/** Decrypts one credential's secret, in memory, for one call. */
export async function credentialSecret(
  keys: ItemKeys,
  credentialId: string,
  secretEnc: string,
): Promise<string> {
  const item = await decryptData(keys, credentialId, secretEnc);
  return (item.data as CredentialData).secret;
}

/** `…abcd`: enough to recognise a key, never enough to use it. */
export const keyHint = (secret: string) => `…${secret.slice(-4)}`;
