// SPDX-License-Identifier: Apache-2.0
// The web app's IndexedDB store, in a real browser.
import { afterEach, describe, expect, it } from 'vitest';
import { CLIENT_IDB_STORES, type ClientIdb, openClientIdb } from '../src/client/index.js';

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
  it('creates every store the schema lists', async () => {
    const db = await fresh();
    expect([...db.db.objectStoreNames].sort()).toEqual(Object.keys(CLIENT_IDB_STORES).sort());
  });

  it('reads, writes, updates and deletes rows with the SQLite row shapes', async () => {
    const db = await fresh();
    await db.put('connection', {
      id: 'conn-1',
      providerId: 'groq',
      baseUrl: null,
      label: 'Groq',
      enabledModels: ['llama'],
      discovery: { models: 3 },
      health: null,
      updatedAt: T,
    });
    expect(await db.get('connection', 'conn-1')).toMatchObject({ label: 'Groq', enabledModels: ['llama'] });
    await db.put('connection', { ...(await db.get('connection', 'conn-1'))!, label: 'Groq (work)' });
    expect((await db.get('connection', 'conn-1'))?.label).toBe('Groq (work)');
    await db.delete('connection', 'conn-1');
    expect(await db.get('connection', 'conn-1')).toBeUndefined();
  });

  it('queries by index, keeps unique names unique, and numbers usage rows itself', async () => {
    const db = await fresh();
    for (const [itemId, seq] of [
      ['b', 2],
      ['a', 1],
      ['c', 3],
    ] as const) {
      await db.put('outbox', { itemId, seq });
    }
    expect((await db.list('outbox', { index: 'seq', limit: 2 })).map((o) => o.itemId)).toEqual(['a', 'b']);
    expect((await db.list('outbox', { index: 'seq', direction: 'prev', limit: 1 }))[0]?.seq).toBe(3);

    const profile = { mode: 'auto' as const, strategy: null, filters: null, updatedAt: T };
    await db.put('profile', { id: 'p1', name: 'coding', ...profile });
    await expect(db.put('profile', { id: 'p2', name: 'coding', ...profile })).rejects.toBeTruthy();

    await db.put('profile_model', {
      profileId: 'p1',
      position: 0,
      connectionId: null,
      model: 'a',
      weight: null,
    });
    expect(await db.get('profile_model', ['p1', 0])).toMatchObject({ model: 'a' });

    await db.put('usage_log', {
      at: T,
      tool: null,
      provider: 'groq',
      model: 'm',
      inputTokens: 1,
      outputTokens: 1,
      costUsd: null,
      latencyMs: 10,
      errorKind: null,
    });
    expect((await db.list('usage_log'))[0]?.id).toBe(1);
  });

  it('commits a multi-store change entirely or not at all', async () => {
    const db = await fresh();
    await db.atomic(['sync_record', 'outbox'], (tx) => {
      tx.objectStore('sync_record').put({
        itemId: 'i1',
        updatedAt: T,
        deleted: false,
        ciphertext: 'AQ',
        deviceId: 'd',
      });
      tx.objectStore('outbox').put({ itemId: 'i1', seq: 1 });
    });
    expect(await db.get('outbox', 'i1')).toEqual({ itemId: 'i1', seq: 1 });
    await expect(
      db.atomic(['sync_record', 'outbox'], (tx) => {
        tx.objectStore('sync_record').put({
          itemId: 'i2',
          updatedAt: T,
          deleted: false,
          ciphertext: 'AQ',
          deviceId: 'd',
        });
        tx.objectStore('outbox').add({ itemId: 'i1', seq: 2 }); // duplicate key: the whole transaction aborts
      }),
    ).rejects.toBeTruthy();
    expect(await db.get('sync_record', 'i2')).toBeUndefined();
  });
});
