// SPDX-License-Identifier: Apache-2.0
// Model facts from models.dev's api.json, read at build time only (doc/04-gateway.md, catalog sources).
// Only facts are kept: limits, capabilities and prices (15-open-questions.md, Q7). Entries that don't look right
// are skipped, never guessed.
import type { CatalogModel } from './schema.js';

type Loose = Record<string, unknown>;

const isObject = (v: unknown): v is Loose => v !== null && typeof v === 'object' && !Array.isArray(v);
const positiveInt = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);
const price = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);

/** Drops undefined fields, so the catalog stays small and stable. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** The models.dev facts for one provider, sorted by model id. */
export function modelsFromModelsDev(data: unknown, providerId: string): CatalogModel[] {
  if (!isObject(data)) return [];
  const provider = data[providerId];
  if (!isObject(provider) || !isObject(provider.models)) return [];
  const models: CatalogModel[] = [];
  for (const [key, raw] of Object.entries(provider.models)) {
    if (!isObject(raw)) continue;
    const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : key;
    if (!id) continue;
    const limit = isObject(raw.limit) ? raw.limit : {};
    const cost = isObject(raw.cost) ? raw.cost : undefined;
    const input =
      isObject(raw.modalities) && Array.isArray(raw.modalities.input) ? raw.modalities.input : undefined;
    const pricing = cost
      ? compact({
          input: price(cost.input),
          output: price(cost.output),
          cache_read: price(cost.cache_read),
          cache_write: price(cost.cache_write),
        })
      : undefined;
    models.push(
      compact({
        id,
        name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : undefined,
        context_window: positiveInt(limit.context),
        max_output: positiveInt(limit.output),
        tools: bool(raw.tool_call),
        vision: input ? input.includes('image') : undefined,
        reasoning: bool(raw.reasoning),
        open_weights: bool(raw.open_weights),
        pricing: pricing && Object.keys(pricing).length > 0 ? pricing : undefined,
      }),
    );
  }
  return models.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
