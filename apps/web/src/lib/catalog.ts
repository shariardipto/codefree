// SPDX-License-Identifier: Apache-2.0
// The signed catalog in the browser (doc/04-gateway.md, catalog): fetched from this origin's static copy, checked
// against the built-in keys, cached in IndexedDB and refreshed at most once a day. The GitHub mirror isn't tried
// here: the CSP allows this origin only. Until a catalog is there (none published yet, or it can't be checked), the
// registry's providers built into the app stand in, with no model lists: the model is named when connecting.
import {
  CATALOG_PUBLIC_KEYS,
  type CatalogCacheStore,
  type CatalogModel,
  type CatalogProvider,
  loadCatalog,
} from '@codefree/catalog';
import { PROVIDERS } from '@codefree/registry';
import type { ModelEntry } from '@codefree/sync';
import { clientIdb } from './store.js';

/** Set only by the browser tests' build (vite.config.ts); production builds trust the built-in keys. */
declare const __CODEFREE_TEST_CATALOG_KEY__: string;
const TRUSTED = __CODEFREE_TEST_CATALOG_KEY__ ? [__CODEFREE_TEST_CATALOG_KEY__] : CATALOG_PUBLIC_KEYS;

const CACHE_ID = 'catalog';

/** The cache in IndexedDB. One that can't be opened (another tab on an older version, private browsing) is none. */
const store: CatalogCacheStore = {
  async read() {
    try {
      const row = await (await clientIdb()).get('catalog_cache', CACHE_ID);
      return row
        ? { body: row.body, signature: row.signature, etag: row.etag, fetchedAt: row.fetchedAt }
        : undefined;
    } catch {
      return undefined;
    }
  },
  async write(entry) {
    try {
      await (await clientIdb()).put('catalog_cache', { id: CACHE_ID, ...entry });
    } catch {
      // Not cached: the next visit fetches it again.
    }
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

/** The registry's providers, built into the app, as catalog entries with no model lists. */
export function builtInProviders(): CatalogProvider[] {
  return PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    base_url: p.baseUrl,
    ...(p.baseUrlParams.length > 0 ? { base_url_params: p.baseUrlParams } : {}),
    ...(p.local ? { local: true } : {}),
    auth: {
      type: p.auth.type,
      ...('name' in p.auth ? { name: p.auth.name } : {}),
      ...(p.keyUrl ? { key_url: p.keyUrl } : {}),
    },
    discovery: { type: 'openai-models' },
    quirks: [...p.quirks],
    status: p.status === 'verified' ? 'verified' : 'unverified',
    models: [],
  }));
}

/** The providers to offer: the signed catalog's, or the built-in ones while there is none. */
export function offeredProviders(catalog: { providers: CatalogProvider[] } | null | undefined): {
  providers: CatalogProvider[];
  builtIn: boolean;
} {
  return catalog?.providers.length
    ? { providers: catalog.providers, builtIn: false }
    : { providers: builtInProviders(), builtIn: true };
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
      (!f.onlyLocal || p.local === true) &&
      (!f.onlyFree || isFree(p)) &&
      (!f.protocol || p.protocol === f.protocol),
  );
}

/** What a model costs, from the catalog: free, or paid with its price per million tokens when listed. */
export type ModelCost =
  | { free: true; freeTier?: true }
  | { free: false; price?: { input?: number; output?: number } };

/**
 * Free: a listed price of 0 (input and output), an OpenRouter-style `:free` model, or, with no price listed, a provider
 * whose free tier covers it. Paid: everything else, with the price when the catalog has one.
 */
export function modelCost(provider: CatalogProvider | undefined, modelId: string): ModelCost {
  const pricing = provider?.models.find((m) => m.id === modelId)?.pricing;
  const listed = pricing?.input !== undefined || pricing?.output !== undefined;
  if (modelId.endsWith(':free') || (listed && (pricing?.input ?? 0) === 0 && (pricing?.output ?? 0) === 0))
    return { free: true };
  if (!listed && provider?.free_tier !== undefined) return { free: true, freeTier: true };
  return listed
    ? {
        free: false,
        price: {
          ...(pricing?.input !== undefined ? { input: pricing.input } : {}),
          ...(pricing?.output !== undefined ? { output: pricing.output } : {}),
        },
      }
    : { free: false };
}

/** A connection's models in two lists, free first, each in the order given. */
export function splitByCost(
  provider: CatalogProvider | undefined,
  modelIds: readonly string[],
): { free: Array<{ id: string; cost: ModelCost }>; paid: Array<{ id: string; cost: ModelCost }> } {
  const free: Array<{ id: string; cost: ModelCost }> = [];
  const paid: Array<{ id: string; cost: ModelCost }> = [];
  for (const id of modelIds) {
    const cost = modelCost(provider, id);
    (cost.free ? free : paid).push({ id, cost });
  }
  return { free, paid };
}

/** `$0.15 in · $0.60 out per 1M tokens`, or what's known of it. */
export function priceText(cost: ModelCost): string {
  if (cost.free) return cost.freeTier ? 'Free tier' : 'Free';
  const { input, output } = cost.price ?? {};
  const usd = (n: number) => `$${n === 0 || n >= 0.01 ? n.toFixed(2) : n.toPrecision(2)}`;
  const parts = [
    ...(input !== undefined ? [`${usd(input)} in`] : []),
    ...(output !== undefined ? [`${usd(output)} out`] : []),
  ];
  return parts.length > 0 ? `${parts.join(' · ')} per 1M tokens` : 'Price not listed';
}

export const isFree = (p: CatalogProvider) =>
  p.free_tier !== undefined || p.models.some((m) => m.pricing?.input === 0 && m.pricing?.output === 0);

export type { CatalogProvider };
