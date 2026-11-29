// SPDX-License-Identifier: Apache-2.0
// Loading the catalog on a client (doc/04-gateway.md, catalog): check the signature against the built-in keys,
// cache it, and refresh at most once a day. The primary URL is the static asset; the GitHub Release is the mirror.
// A copy that fails the signature check is never used, cached or not: the last good copy stays.
import { CATALOG_PUBLIC_KEYS } from './keys.js';
import { type Catalog, parseCatalog } from './schema.js';
import { verifyCatalog } from './sign.js';

export const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface CachedCatalog {
  body: string;
  signature: string;
  etag: string | null;
  fetchedAt: number;
}

/** Where a client keeps its copy: catalog_cache in SQLite or IndexedDB. */
export interface CatalogCacheStore {
  read(): Promise<CachedCatalog | undefined>;
  write(entry: CachedCatalog): Promise<void>;
}

export type CatalogProblem = 'bad_signature' | 'invalid' | 'unreachable';

export interface LoadedCatalog {
  catalog: Catalog | null;
  source: 'cache' | 'network' | 'none';
  fetchedAt?: number;
  /** Why the newest copy wasn't used, when a refresh was tried and failed. */
  problem?: CatalogProblem;
}

export interface LoadCatalogOptions {
  /** The static asset first, then the mirror. `<url>.sig` holds each one's signature. */
  urls: readonly string[];
  fetch: typeof fetch;
  now: () => number;
  store?: CatalogCacheStore;
  publicKeys?: readonly string[];
  maxAgeMs?: number;
  /** Refresh even if the cached copy is fresh. */
  force?: boolean;
}

async function open(
  body: string,
  signature: string,
  keys: readonly string[],
): Promise<Catalog | CatalogProblem> {
  if (!(await verifyCatalog(body, signature, keys))) return 'bad_signature';
  return parseCatalog(body) ?? 'invalid';
}

export async function loadCatalog(options: LoadCatalogOptions): Promise<LoadedCatalog> {
  const keys = options.publicKeys ?? CATALOG_PUBLIC_KEYS;
  const cached = await options.store?.read();
  const cachedCatalog = cached ? await open(cached.body, cached.signature, keys) : undefined;
  const good = typeof cachedCatalog === 'object' ? cachedCatalog : null;
  const fromCache = (problem?: CatalogProblem): LoadedCatalog =>
    good && cached
      ? { catalog: good, source: 'cache', fetchedAt: cached.fetchedAt, ...(problem ? { problem } : {}) }
      : { catalog: null, source: 'none', ...(problem ? { problem } : {}) };

  if (
    good &&
    cached &&
    !options.force &&
    options.now() - cached.fetchedAt < (options.maxAgeMs ?? CATALOG_MAX_AGE_MS)
  ) {
    return fromCache();
  }

  let problem: CatalogProblem = 'unreachable';
  for (const [index, url] of options.urls.entries()) {
    try {
      const etag = index === 0 && good ? cached?.etag : null; // the mirror has its own etags
      const res = await options.fetch(url, {
        headers: etag ? { 'if-none-match': etag } : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 304 && good && cached) {
        await options.store?.write({ ...cached, fetchedAt: options.now() });
        return { catalog: good, source: 'cache', fetchedAt: options.now() };
      }
      if (!res.ok) {
        await res.body?.cancel();
        continue;
      }
      const body = await res.text();
      const sigRes = await options.fetch(`${url}.sig`, { signal: AbortSignal.timeout(10_000) });
      if (!sigRes.ok) {
        await sigRes.body?.cancel();
        problem = 'bad_signature';
        continue;
      }
      const signature = (await sigRes.text()).trim();
      const opened = await open(body, signature, keys);
      if (typeof opened !== 'object') {
        problem = opened;
        continue; // the mirror may still have a good copy
      }
      const fetchedAt = options.now();
      await options.store?.write({ body, signature, etag: res.headers.get('etag'), fetchedAt });
      return { catalog: opened, source: 'network', fetchedAt };
    } catch {
      // Network error or timeout: try the next URL.
    }
  }
  return fromCache(problem);
}

/** The catalog entry for one provider, if the catalog lists it. */
export function catalogProvider(catalog: Catalog | null, providerId: string) {
  return catalog?.providers.find((p) => p.id === providerId);
}
