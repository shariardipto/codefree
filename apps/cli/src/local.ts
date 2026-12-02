// SPDX-License-Identifier: Apache-2.0
// Small helpers over the client database: the meta table (device id, server, user, the cached settings).
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import { eq } from 'drizzle-orm';

export type MetaKey =
  | 'device_id'
  | 'server_url'
  | 'user_id'
  | 'email'
  | 'endpoints'
  | 'mode'
  /** The settings document and its version (settings-sync.ts), and the keys sealed under the local master key. */
  | 'settings'
  | 'settings_keys'
  /** Free-list marks a provider's answers left here, sent with the next settings write (free-marks.ts). */
  | 'pending_marks'
  /** The free models each connection's provider listed on the server (ADR-047). */
  | 'model_lists'
  /** The local API key for apps, sealed under the local master key (stats.ts). */
  | 'api_key'
  /** What `codefree setup` wrote, for undo (setup/commands.ts). */
  | 'setup_history'
  /** True when the gateway keeps prompt text in this device's request log (analytics.ts). */
  | 'log_prompts'
  /** The models discovered for a connection on this machine. */
  | `models:${string}`
  /** The UTC day this machine last uploaded its usage (usage-upload.ts). */
  | 'usage_uploaded_day';

export async function getMeta<T = unknown>(db: ClientDb, key: MetaKey): Promise<T | undefined> {
  const [row] = await db.select().from(c.meta).where(eq(c.meta.key, key));
  return row?.value as T | undefined;
}

export async function setMeta(db: ClientDb, key: MetaKey, value: unknown): Promise<void> {
  await db.insert(c.meta).values({ key, value }).onConflictDoUpdate({ target: c.meta.key, set: { value } });
}

export async function deleteMeta(db: ClientDb, key: MetaKey): Promise<void> {
  await db.delete(c.meta).where(eq(c.meta.key, key));
}

/** This install's id, made once. Synced records carry it as `device_id` until sign-in gives a server one. */
export async function localDeviceId(db: ClientDb): Promise<string> {
  const existing = await getMeta<string>(db, 'device_id');
  if (existing) return existing;
  const id = `local-${crypto.randomUUID()}`;
  await setMeta(db, 'device_id', id);
  return id;
}
