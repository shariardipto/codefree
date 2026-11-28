// SPDX-License-Identifier: Apache-2.0
// The web app's copy of the client schema in IndexedDB (doc/08-data-api.md, client tables). Rows have the same shape
// as the SQLite rows (the Drizzle row types); the CLI-only tables are left out, and playground_history is web only.
// A small promise wrapper over the IndexedDB API: no dependency, web-standard only (R6).
import type * as c from './schema.js';

export interface PlaygroundEntry {
  id: string;
  createdAt: number;
  /** Encrypted with the vault key before it is stored. */
  ciphertext: string;
}

export interface ClientRows {
  meta: typeof c.meta.$inferSelect;
  sync_record: typeof c.syncRecord.$inferSelect;
  outbox: typeof c.outbox.$inferSelect;
  connection: typeof c.connection.$inferSelect;
  credential: typeof c.credential.$inferSelect;
  profile: typeof c.profile.$inferSelect;
  profile_model: typeof c.profileModel.$inferSelect;
  model_alias: typeof c.modelAlias.$inferSelect;
  setting: typeof c.setting.$inferSelect;
  mcp_server: typeof c.mcpServer.$inferSelect;
  router_state: typeof c.routerState.$inferSelect;
  usage_log: typeof c.usageLog.$inferSelect;
  catalog_cache: typeof c.catalogCache.$inferSelect;
  playground_history: PlaygroundEntry;
}
export type StoreName = keyof ClientRows;

interface StoreSpec {
  keyPath: string | string[];
  autoIncrement?: boolean;
  indexes?: Record<string, { keyPath: string | string[]; unique?: boolean }>;
}

/** Bump the version and extend `upgrade` for every change; changes are additive, like SQL migrations. */
export const CLIENT_IDB_VERSION = 1;

export const CLIENT_IDB_STORES: Readonly<Record<StoreName, StoreSpec>> = {
  meta: { keyPath: 'key' },
  sync_record: { keyPath: 'itemId' },
  outbox: { keyPath: 'itemId', indexes: { seq: { keyPath: 'seq' } } },
  connection: { keyPath: 'id' },
  credential: { keyPath: 'id', indexes: { connectionId: { keyPath: 'connectionId' } } },
  profile: { keyPath: 'id', indexes: { name: { keyPath: 'name', unique: true } } },
  profile_model: { keyPath: ['profileId', 'position'], indexes: { profileId: { keyPath: 'profileId' } } },
  model_alias: { keyPath: 'name' },
  setting: { keyPath: 'key' },
  mcp_server: { keyPath: 'id' },
  router_state: { keyPath: 'id' },
  usage_log: { keyPath: 'id', autoIncrement: true, indexes: { at: { keyPath: 'at' } } },
  catalog_cache: { keyPath: 'id' },
  playground_history: { keyPath: 'id', indexes: { createdAt: { keyPath: 'createdAt' } } },
};

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const finished = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    // A failed request reaches the transaction before tx.error is set, so take the error from the request.
    tx.onerror = (event) =>
      reject((event.target as IDBRequest | null)?.error ?? tx.error ?? new Error('IndexedDB request failed'));
  });

export interface ListOptions {
  index?: string;
  range?: IDBKeyRange;
  direction?: IDBCursorDirection;
  limit?: number;
}

export class ClientIdb {
  constructor(readonly db: IDBDatabase) {}

  async get<S extends StoreName>(store: S, key: IDBValidKey): Promise<ClientRows[S] | undefined> {
    const tx = this.db.transaction(store, 'readonly');
    return (await done(tx.objectStore(store).get(key))) as ClientRows[S] | undefined;
  }

  async put<S extends StoreName>(store: S, row: ClientRows[S] | Omit<ClientRows[S], 'id'>): Promise<void> {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).put(row);
    await finished(tx);
  }

  async delete(store: StoreName, key: IDBValidKey | IDBKeyRange): Promise<void> {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    await finished(tx);
  }

  async clear(store: StoreName): Promise<void> {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    await finished(tx);
  }

  async list<S extends StoreName>(store: S, options: ListOptions = {}): Promise<Array<ClientRows[S]>> {
    const tx = this.db.transaction(store, 'readonly');
    const source = options.index ? tx.objectStore(store).index(options.index) : tx.objectStore(store);
    const rows: Array<ClientRows[S]> = [];
    await new Promise<void>((resolve, reject) => {
      const request = source.openCursor(options.range ?? null, options.direction ?? 'next');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || (options.limit !== undefined && rows.length >= options.limit)) return resolve();
        rows.push(cursor.value as ClientRows[S]);
        cursor.continue();
      };
    });
    return rows;
  }

  /** Runs `work` in one transaction over `stores`; it commits only if every request succeeds. */
  async atomic(stores: StoreName[], work: (tx: IDBTransaction) => void): Promise<void> {
    const tx = this.db.transaction(stores, 'readwrite');
    work(tx);
    await finished(tx);
  }

  close(): void {
    this.db.close();
  }
}

/** Opens (and creates or upgrades) the client database. `factory` lets tests use a separate database. */
export function openClientIdb(name = 'codefree', factory: IDBFactory = indexedDB): Promise<ClientIdb> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, CLIENT_IDB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [store, spec] of Object.entries(CLIENT_IDB_STORES)) {
        if (db.objectStoreNames.contains(store)) continue;
        const created = db.createObjectStore(store, {
          keyPath: spec.keyPath,
          ...(spec.autoIncrement ? { autoIncrement: true } : {}),
        });
        for (const [name, index] of Object.entries(spec.indexes ?? {})) {
          created.createIndex(name, index.keyPath, { unique: index.unique ?? false });
        }
      }
    };
    request.onsuccess = () => resolve(new ClientIdb(request.result));
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error('The client database is open in another tab with an older version.'));
  });
}
