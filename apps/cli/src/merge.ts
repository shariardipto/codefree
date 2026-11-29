// SPDX-License-Identifier: Apache-2.0
// The merge on first sign-in after local mode (doc/05-accounts-sync.md, local mode).
// Items made without an account are under the local master key. Signing in reads them in memory, compares them
// with the account's items, and re-encrypts the chosen ones under the vault key. Nothing under the local key is
// ever pushed.
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import type { ConnectionData, ItemDataByKind, ItemKind, ProfileData } from './items.js';
import { decryptData } from './items.js';
import { getMeta } from './local.js';
import type { Services } from './services.js';
import { type ItemKeys, loadLocalKeys } from './vault.js';

export interface Item<K extends ItemKind = ItemKind> {
  itemId: string;
  kind: K;
  data: ItemDataByKind[K];
}

export interface Conflict {
  kind: 'profile' | 'alias';
  name: string;
  /** This machine's version, with connection ids already pointing at the account's connections. */
  local: Item;
  server: Item;
}

export interface MergePlan {
  /** New to the account: written under the vault key with their own ids. */
  uploads: Item[];
  /** Same name, different contents: the user picks a winner. */
  conflicts: Conflict[];
  /** Already in the account, so left out. */
  same: number;
}

/** Decrypts every live record that opens with `keys`; `only` limits it to (or `except` excludes) some ids. */
export async function readItems(
  db: ClientDb,
  keys: ItemKeys,
  filter: { only?: ReadonlySet<string>; except?: ReadonlySet<string> } = {},
): Promise<Item[]> {
  const items: Item[] = [];
  for (const record of await db.select().from(c.syncRecord)) {
    if (record.deleted || !record.ciphertext) continue;
    if (filter.only && !filter.only.has(record.itemId)) continue;
    if (filter.except?.has(record.itemId)) continue;
    try {
      const item = await decryptData(keys, record.itemId, record.ciphertext);
      items.push({ itemId: record.itemId, kind: item.kind as ItemKind, data: item.data as never });
    } catch {
      // Another key's record: an account item while in local mode, or the reverse.
    }
  }
  return items;
}

/** What this machine made in local mode and hasn't merged yet. Empty unless the install is in local mode. */
export async function readLocalItems(services: Services, db: ClientDb): Promise<Item[]> {
  if ((await getMeta(db, 'mode')) !== 'local') return [];
  return readItems(db, await loadLocalKeys(services));
}

const ofKind = <K extends ItemKind>(items: readonly Item[], kind: K) =>
  items.filter((i): i is Item<K> => i.kind === kind);

/** JSON with sorted keys and no empty values, so equal settings compare equal however they were written. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && v !== null)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Compares this machine's items with the account's:
 *  - a connection is already there when the account has one for the same provider and URL with the same key
 *    (or both have none); it and its key are left out, and local profiles point at the account's copy;
 *  - a profile or alias whose name the account already uses is a conflict if the contents differ;
 *  - everything else is uploaded.
 */
export function planMerge(local: readonly Item[], account: readonly Item[]): MergePlan {
  const plan: MergePlan = { uploads: [], conflicts: [], same: 0 };
  const secretOf = (items: readonly Item[], connectionId: string) =>
    ofKind(items, 'credential').find((cred) => cred.data.connection_id === connectionId)?.data.secret;
  const sameConnection = (a: ConnectionData, aSecret?: string) => (b: Item<'connection'>) =>
    a.provider === b.data.provider &&
    (a.base_url ?? '') === (b.data.base_url ?? '') &&
    aSecret === secretOf(account, b.itemId);

  const connectionIds = new Map<string, string>(); // local id → the account's id, for duplicates
  for (const conn of ofKind(local, 'connection')) {
    const existing = ofKind(account, 'connection').find(
      sameConnection(conn.data, secretOf(local, conn.itemId)),
    );
    if (existing) {
      connectionIds.set(conn.itemId, existing.itemId);
      plan.same += 1;
    } else {
      plan.uploads.push(conn);
    }
  }
  const uploadedConnections = new Set(plan.uploads.map((i) => i.itemId));
  for (const cred of ofKind(local, 'credential')) {
    if (uploadedConnections.has(cred.data.connection_id)) plan.uploads.push(cred);
    // Otherwise its connection is already in the account (with this key), or was removed.
  }

  const named = (item: Item<'profile'> | Item<'alias'>, kind: 'profile' | 'alias') => {
    const server = (kind === 'profile' ? ofKind(account, 'profile') : ofKind(account, 'alias')).find(
      (s) => s.data.name === item.data.name,
    );
    if (!server) plan.uploads.push(item);
    else if (canonical(server.data) === canonical(item.data)) plan.same += 1;
    else plan.conflicts.push({ kind, name: item.data.name, local: item, server });
  };
  for (const profile of ofKind(local, 'profile')) {
    const data: ProfileData = {
      ...profile.data,
      models: profile.data.models.map((m) =>
        m.connection_id && connectionIds.has(m.connection_id)
          ? { ...m, connection_id: connectionIds.get(m.connection_id) as string }
          : m,
      ),
    };
    named({ ...profile, data }, 'profile');
  }
  for (const alias of ofKind(local, 'alias')) named(alias, 'alias');
  return plan;
}

/** The writes once each conflict has a winner: a local winner replaces the account's item, under its id. */
export function mergeWrites(plan: MergePlan, keepLocal: (conflict: Conflict) => boolean): Item[] {
  return [
    ...plan.uploads,
    ...plan.conflicts
      .filter(keepLocal)
      .map((conflict) => ({ ...conflict.local, itemId: conflict.server.itemId })),
  ];
}

export interface MergeCounts {
  connections: number;
  profiles: number;
  aliases: number;
}

export function countWrites(writes: readonly Item[]): MergeCounts {
  return {
    connections: ofKind(writes, 'connection').length,
    profiles: ofKind(writes, 'profile').length,
    aliases: ofKind(writes, 'alias').length,
  };
}

/** "1 connection, 2 profiles and 1 alias" (keys go with their connections). */
export function describeCounts(counts: MergeCounts): string {
  const parts = [
    [counts.connections, 'connection'],
    [counts.profiles, 'profile'],
    [counts.aliases, 'alias'],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, word]) => `${n} ${word}${n === 1 ? '' : word === 'alias' ? 'es' : 's'}`);
  if (parts.length === 0) return 'nothing';
  return parts.length === 1 ? (parts[0] as string) : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}
