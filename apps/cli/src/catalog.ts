// SPDX-License-Identifier: Apache-2.0
// The signed catalog on this machine (doc/04-gateway.md, catalog): cached in catalog_cache, refreshed at most once
// a day, and only ever used after its signature checks out. Model facts for new connections come from here; a
// model the catalog doesn't know gets assumed facts, marked as such (doc/07-clients.md).
import {
  type Catalog,
  type CatalogCacheStore,
  catalogProvider,
  type LoadedCatalog,
  loadCatalog,
} from '@codefree/catalog';
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import { DEFAULT_ENDPOINTS } from '@codefree/shared';
import { eq } from 'drizzle-orm';
import { resolveServer } from './api.js';
import type { ParsedArgs } from './args.js';
import type { ModelEntry } from './items.js';
import { getMeta } from './local.js';
import type { Services } from './services.js';

const CACHE_ID = 'catalog';

/** Facts assumed for a model the catalog doesn't know. */
export const ASSUMED: Omit<ModelEntry, 'id'> = { context_window: 128_000, tools: true, assumed: true };

export function sqliteCatalogStore(db: ClientDb): CatalogCacheStore {
  return {
    async read() {
      const [row] = await db.select().from(c.catalogCache).where(eq(c.catalogCache.id, CACHE_ID));
      return row
        ? { body: row.body, signature: row.signature, etag: row.etag, fetchedAt: row.fetchedAt }
        : undefined;
    },
    async write(entry) {
      const row = { id: CACHE_ID, ...entry };
      await db.insert(c.catalogCache).values(row).onConflictDoUpdate({ target: c.catalogCache.id, set: row });
    },
  };
}

/** The server's static copy first, then the catalog the discovery file names, then the GitHub mirror (R10). */
export async function catalogUrls(services: Services, args: ParsedArgs): Promise<string[]> {
  const server = await resolveServer(services, args);
  const discovered = await getMeta<{ catalog?: string; catalog_mirror?: string }>(
    await services.db(),
    'endpoints',
  );
  return [
    ...new Set([
      `${server}/catalog/v1/catalog.json`,
      discovered?.catalog ?? DEFAULT_ENDPOINTS.catalog,
      discovered?.catalog_mirror ?? DEFAULT_ENDPOINTS.catalog_mirror,
    ]),
  ];
}

/** The catalog cached on this machine, signature checked, without going to the network (for the gateway). */
export async function cachedCatalog(services: Services): Promise<Catalog | null> {
  const { catalog } = await loadCatalog({
    urls: [],
    fetch: services.fetch,
    now: () => services.clock.now(),
    store: sqliteCatalogStore(await services.db()),
    ...(services.catalogKeys ? { publicKeys: services.catalogKeys } : {}),
  });
  return catalog;
}

/**
 * The signed catalog exactly as served, with its signature, for a page that checks it itself (the desktop app's):
 * the copy this machine keeps, refreshed at most daily. Nothing when there is no good copy.
 */
export async function signedCatalogCopy(
  services: Services,
  args: ParsedArgs,
): Promise<{ body: string; signature: string } | undefined> {
  const loaded = await loadCliCatalog(services, args);
  if (!loaded.catalog) return undefined;
  const row = await sqliteCatalogStore(await services.db()).read();
  return row ? { body: row.body, signature: row.signature } : undefined;
}

export async function loadCliCatalog(
  services: Services,
  args: ParsedArgs,
  options: { force?: boolean } = {},
): Promise<LoadedCatalog> {
  return loadCatalog({
    urls: await catalogUrls(services, args),
    fetch: services.fetch,
    now: () => services.clock.now(),
    store: sqliteCatalogStore(await services.db()),
    ...(services.catalogKeys ? { publicKeys: services.catalogKeys } : {}),
    ...(options.force ? { force: true } : {}),
  });
}

/** A model's facts: the catalog's when it knows the model's context size, otherwise assumed. */
/** What an embedding model the catalog doesn't know is assumed to take. */
export const ASSUMED_EMBEDDING: Omit<ModelEntry, 'id'> = {
  context_window: 8_192,
  embedding: true,
  assumed: true,
};

export function modelEntry(
  catalog: Catalog | null,
  providerId: string,
  modelId: string,
  options: { embedding?: boolean } = {},
): ModelEntry {
  const known = catalogProvider(catalog, providerId)?.models.find((m) => m.id === modelId);
  if (known?.embedding || options.embedding) {
    if (!known?.embedding) return { id: modelId, ...ASSUMED_EMBEDDING };
    return {
      id: modelId,
      context_window: known.context_window ?? ASSUMED_EMBEDDING.context_window,
      embedding: true,
      ...(known.dimensions ? { dimensions: known.dimensions } : {}),
    };
  }
  if (!known?.context_window) return { id: modelId, ...ASSUMED };
  return {
    id: modelId,
    context_window: known.context_window,
    tools: known.tools === true,
    ...(known.vision ? { vision: true } : {}),
  };
}
