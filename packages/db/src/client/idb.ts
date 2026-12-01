// SPDX-License-Identifier: Apache-2.0
// The website's IndexedDB (doc/08-data-api.md, client tables): what it caches in this browser, the signed catalog. It
// keeps nothing of the account (ADR-041, ADR-042): the settings come from the API.
// A small promise wrapper over the IndexedDB API: no dependency, web-standard only (R6).
import type * as c from './schema.js';

export interface ClientRows {
  meta: typeof c.meta.$inferSelect;
  catalog_cache: typeof c.catalogCache.$inferSelect;
}
export type StoreName = keyof ClientRows;

interface StoreSpec {
  keyPath: string | string[];
  autoIncrement?: boolean;
  indexes?: Record<string, { keyPath: string | string[]; unique?: boolean }>;
}

/**
 * Bump the version for every change. Version 2 (ADR-040) dropped the stores of the vault, item sync and the Playground:
 * an upgrade deletes any store this list doesn't name.
 */
export const CLIENT_IDB_VERSION = 2;

export const CLIENT_IDB_STORES: Readonly<Record<StoreName, StoreSpec>> = {
  meta: { keyPath: 'key' },
  catalog_cache: { keyPath: 'id' },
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
  constructor(readonly db: IDBDatabase) {
    // A newer version of the page in another tab needs this connection closed to upgrade.
    db.onversionchange = () => db.close();
  }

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
      for (const store of [...db.objectStoreNames])
        if (!(store in CLIENT_IDB_STORES)) db.deleteObjectStore(store);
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
