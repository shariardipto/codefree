// SPDX-License-Identifier: Apache-2.0
// This browser's IndexedDB (doc/08-data-api.md, client tables): the signed catalog's cache. Since Phase 5 nothing of
// the account is kept here (ADR-041, ADR-042): no vault key, no items; the settings come from the API.
import { type ClientIdb, openClientIdb, type StoreName } from '@codefree/db/client';

let opened: Promise<ClientIdb> | undefined;

export function clientIdb(): Promise<ClientIdb> {
  opened ??= openClientIdb();
  return opened;
}

/** Sign-out: clears what this browser keeps (only caches now). */
export async function clearEverything(): Promise<void> {
  const idb = await clientIdb();
  const stores = [...idb.db.objectStoreNames] as StoreName[];
  for (const store of stores) await idb.clear(store);
}
