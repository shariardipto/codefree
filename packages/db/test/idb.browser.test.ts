// SPDX-License-Identifier: Apache-2.0
// The website's IndexedDB store, in a real browser.
import { afterEach, describe, expect, it } from 'vitest';
import { CLIENT_IDB_STORES, CLIENT_IDB_VERSION, type ClientIdb, openClientIdb } from '../src/client/index.js';

const T = 1_795_900_000_000;
let opened: ClientIdb | undefined;
let name = '';

async function fresh(): Promise<ClientIdb> {
  name = `codefree-test-${crypto.randomUUID()}`;
  opened = await openClientIdb(name);
  return opened;
}

afterEach(async () => {
  opened?.close();
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = request.onerror = () => resolve(undefined);
  });
});

describe('client IndexedDB', () => {
  it('creates only the stores the schema lists: the catalog cache and meta', async () => {
    const db = await fresh();
    expect([...db.db.objectStoreNames].sort()).toEqual(Object.keys(CLIENT_IDB_STORES).sort());
    expect(Object.keys(CLIENT_IDB_STORES).sort()).toEqual(['catalog_cache', 'meta']);
  });

  it('drops the old stores (vault, items, Playground) when a version 1 database upgrades', async () => {
    name = `codefree-test-${crypto.randomUUID()}`;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        for (const store of ['meta', 'sync_record', 'outbox', 'credential', 'playground_history'])
          request.result.createObjectStore(store, { keyPath: 'id' });
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    opened = await openClientIdb(name);
    expect(opened.db.version).toBe(CLIENT_IDB_VERSION);
    expect([...opened.db.objectStoreNames].sort()).toEqual(['catalog_cache', 'meta']);
  });

  it('reads, writes, lists and clears rows with the SQLite row shapes', async () => {
    const db = await fresh();
    await db.put('catalog_cache', {
      id: 'catalog',
      etag: '"v1"',
      body: '{}',
      signature: 'sig',
      fetchedAt: T,
    });
    expect(await db.get('catalog_cache', 'catalog')).toMatchObject({ etag: '"v1"', fetchedAt: T });
    await db.put('meta', { key: 'theme', value: 'dark' });
    expect((await db.list('meta')).map((m) => m.key)).toEqual(['theme']);
    await db.delete('meta', 'theme');
    expect(await db.get('meta', 'theme')).toBeUndefined();
    await db.clear('catalog_cache');
    expect(await db.list('catalog_cache')).toEqual([]);
  });

  it('commits a multi-store change entirely or not at all', async () => {
    const db = await fresh();
    await db.atomic(['meta', 'catalog_cache'], (tx) => {
      tx.objectStore('meta').put({ key: 'catalog_checked', value: T });
      tx.objectStore('catalog_cache').put({
        id: 'catalog',
        etag: null,
        body: '{}',
        signature: 'sig',
        fetchedAt: T,
      });
    });
    expect(await db.get('meta', 'catalog_checked')).toEqual({ key: 'catalog_checked', value: T });
    await expect(
      db.atomic(['meta', 'catalog_cache'], (tx) => {
        tx.objectStore('meta').put({ key: 'other', value: 1 });
        tx.objectStore('catalog_cache').add({
          id: 'catalog',
          etag: null,
          body: '{}',
          signature: 'sig',
          fetchedAt: T,
        }); // duplicate key
      }),
    ).rejects.toBeTruthy();
    expect(await db.get('meta', 'other')).toBeUndefined();
  });
});
