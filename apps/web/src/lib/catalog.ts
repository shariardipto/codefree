// SPDX-License-Identifier: Apache-2.0
// The signed catalog in the browser (doc/04-gateway.md, catalog): fetched from this origin's static copy, checked
// against the built-in keys, cached in IndexedDB and refreshed at most once a day. The GitHub mirror isn't tried
// here: the CSP allows this origin only.
import {
  CATALOG_PUBLIC_KEYS,
  type CatalogCacheStore,
  type CatalogModel,
  type CatalogProvider,
  loadCatalog,
} from '@codefree/catalog';
import type { ModelEntry } from '@codefree/sync';
import { clientIdb } from './store.js';

/** Set only by the browser tests' build (vite.config.ts); production builds trust the built-in keys. */
declare const __CODEFREE_TEST_CATALOG_KEY__: string;
const TRUSTED = __CODEFREE_TEST_CATALOG_KEY__ ? [__CODEFREE_TEST_CATALOG_KEY__] : CATALOG_PUBLIC_KEYS;

const CACHE_ID = 'catalog';

const store: CatalogCacheStore = {
  async read() {
    const row = await (await clientIdb()).get('catalog_cache', CACHE_ID);
    return row
      ? { body: row.body, signature: row.signature, etag: row.etag, fetchedAt: row.fetchedAt }
      : undefined;
  },
  async write(entry) {
    await (await clientIdb()).put('catalog_cache', { id: CACHE_ID, ...entry });
  },
};

export function fetchCatalog() {
  return loadCatalog({
    urls: ['/catalog/v1/catalog.json'],
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    store,
    publicKeys: TRUSTED,
  });
}

/** A catalog model as a connection keeps it; unknown sizes are assumed and marked. */
export function modelEntry(model: CatalogModel): ModelEntry {
  if (model.embedding)
    return {
      id: model.id,
      context_window: model.context_window ?? 8_192,
      embedding: true,
      ...(model.dimensions ? { dimensions: model.dimensions } : {}),
    };
  return model.context_window
    ? {
        id: model.id,
        context_window: model.context_window,
        tools: model.tools === true,
        ...(model.vision ? { vision: true } : {}),
      }
    : { id: model.id, context_window: 128_000, tools: true, assumed: true };
}

/** A provider the nightly probe disabled: hidden from the catalog, and noted on a connection to it. */
export const isDisabled = (p: CatalogProvider) => p.probe?.ok === false;

/** The notice on a connection to a disabled provider, or undefined. */
export function disabledNotice(p: CatalogProvider | undefined): string | undefined {
  if (!p || !isDisabled(p)) return undefined;
  const since = p.probe?.since ?? p.probe?.checked;
  return `${p.name} is disabled: it failed the nightly check${since ? ` on ${since}` : ''}${
    p.probe?.detail ? ` (${p.probe.detail})` : ''
  }. Requests skip it until it passes again.`;
}

export interface CatalogFilters {
  query: string;
  onlyBrowser: boolean;
  onlyLocal: boolean;
  onlyFree: boolean;
  protocol: string;
}

/** The providers the catalog list shows: matching the filters, and never a disabled one. */
export function visibleProviders(all: readonly CatalogProvider[], f: CatalogFilters): CatalogProvider[] {
  return all.filter(
    (p) =>
      !isDisabled(p) &&
      (!f.query || `${p.name} ${p.id}`.toLowerCase().includes(f.query.toLowerCase())) &&
      (!f.onlyBrowser || worksInBrowser(p)) &&
      (!f.onlyLocal || p.local === true) &&
      (!f.onlyFree || isFree(p)) &&
      (!f.protocol || p.protocol === f.protocol),
  );
}

export const isFree = (p: CatalogProvider) =>
  p.free_tier !== undefined || p.models.some((m) => m.pricing?.input === 0 && m.pricing?.output === 0);

export const worksInBrowser = (p: CatalogProvider) => p.browser?.cors === true;

export type { CatalogProvider };
