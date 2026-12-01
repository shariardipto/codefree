// SPDX-License-Identifier: Apache-2.0
// The server's free list (ADR-047): the catalog's providers that have a free rule, with only what listing their
// models needs. It's built with the catalog as `free.json`, small enough for the Worker to read within its CPU budget,
// where the whole catalog isn't.
import { freeStatus } from './free.js';
import type { Catalog, FreeRule } from './schema.js';

export interface FreeListProvider {
  id: string;
  base_url: string;
  base_url_params?: string[];
  auth: { type: string; name?: string };
  discovery: { type: string };
  free: FreeRule;
  /** Models the catalog knows to be free, and how. */
  models: Record<string, 'model' | 'plan'>;
  /** Models the catalog knows and the free list doesn't make free (paid, or a probe said "needs a paid plan"). */
  hidden: string[];
}

export interface FreeList {
  format: 1;
  generated_at: string;
  providers: FreeListProvider[];
}

/** At most this many free ids are kept per connection. */
export const MAX_LISTED = 500;

export function freeListOf(catalog: Catalog): FreeList {
  return {
    format: 1,
    generated_at: catalog.generated_at,
    providers: catalog.providers
      .filter((p) => p.free && !p.local)
      .map((p) => ({
        id: p.id,
        base_url: p.base_url,
        ...(p.base_url_params?.length ? { base_url_params: p.base_url_params } : {}),
        auth: { type: p.auth.type, ...(p.auth.name ? { name: p.auth.name } : {}) },
        discovery: { type: p.discovery.type },
        free: p.free as FreeRule,
        models: Object.fromEntries(p.models.flatMap((m) => (m.free ? [[m.id, m.free]] : []))),
        hidden: p.models.filter((m) => !m.free).map((m) => m.id),
      })),
  };
}

/** The ids in a provider's model list (`{"data": [{"id": ...}]}` and the like), found without parsing it all. */
export function modelIdsIn(text: string): string[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(/"id"\s*:\s*"([^"\\]{1,200})"/g)) {
    const id = (match[1] as string).replace(/^models\//, '');
    ids.add(id);
  }
  return [...ids];
}

/** The free ones among a provider's listed models: the catalog's word where it knows them, else the free rule. */
export function freeIdsOf(entry: FreeListProvider, ids: readonly string[]): string[] {
  const hidden = new Set(entry.hidden);
  const out: string[] = [];
  for (const id of ids) {
    if (out.length >= MAX_LISTED) break;
    if (entry.models[id] || (!hidden.has(id) && freeStatus(entry.free, { id }))) out.push(id);
  }
  return out;
}
