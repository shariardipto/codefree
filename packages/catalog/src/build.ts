// SPDX-License-Identifier: Apache-2.0
// Builds catalog.json (doc/04-gateway.md, catalog). Sources, newest value winning per field:
//  1. the manifests in registry/providers;
//  2. models.dev, for each model's limits, capabilities and prices;
//  3. the nightly CORS probe, for the `browser` field;
//  4. the weekly tool-calling probe, for each model's `tool_calling` (a model keeps its last result until the next);
//  5. the nightly provider probe, for `probe`: a provider that fails is disabled until it passes again.
// A manifest's embedding_models are added to its models (replacing a model of the same id), marked as embeddings.
// When models.dev is unreachable, the last good catalog's model lists stand in, so a build never depends on it.

import { type Liveness, nextLiveness } from './liveness.js';
import { modelsFromModelsDev } from './models-dev.js';
import {
  type BrowserSupport,
  CATALOG_FORMAT,
  type Catalog,
  type CatalogModel,
  type CatalogProvider,
  CatalogSchema,
} from './schema.js';
import type { ToolCalling } from './tool-probe.js';

/** A provider manifest as parsed from YAML (registry/schema/provider.schema.json). */
export interface ProviderManifest {
  id: string;
  name: string;
  protocol: string;
  base_url: string;
  base_url_params?: string[];
  local?: boolean;
  auth: { type: string; name?: string; key_url?: string };
  discovery: { type: string };
  models_source?: 'models.dev' | 'discovery';
  /** The provider's id at models.dev, when it differs from ours. */
  models_dev_id?: string;
  free_tier?: Record<string, number | string>;
  data_policy?: { trains_on_inputs?: boolean; retention_days?: number; source: string };
  terms_url?: string;
  browser?: BrowserSupport;
  quirks?: string[];
  /** Fill in the middle: the style, and the models that do it (all of them when absent). */
  fim?: { style: 'suffix' | 'mistral' | 'deepseek'; models?: string[] };
  /** Image, speech and transcription models: models.dev doesn't list them. */
  media_models?: Array<{ id: string; kind: 'image' | 'speech' | 'transcription' }>;
  /** Embedding models with their vector size: models.dev doesn't list them. */
  embedding_models?: Array<{ id: string; dimensions: number; context_window?: number }>;
  status?: 'unverified' | 'verified';
}

export interface BuildInput {
  manifests: readonly ProviderManifest[];
  /** models.dev's api.json, or undefined when it couldn't be fetched. */
  modelsDev?: unknown;
  /** The last good catalog. */
  previous?: Catalog | null;
  /** CORS probe results by provider id. */
  probes?: Readonly<Record<string, BrowserSupport>>;
  /** Tonight's provider probe results by provider id (none for providers that weren't probed). */
  liveness?: Readonly<Record<string, Liveness>>;
  /** Tool-calling probe results by provider id, then model id. */
  toolProbes?: Readonly<Record<string, Readonly<Record<string, ToolCalling>>>>;
  generatedAt: string;
}

function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

export function buildCatalog(input: BuildInput): Catalog {
  const providers = [...input.manifests]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((m): CatalogProvider => {
      const fresh =
        m.models_source === 'models.dev' ? modelsFromModelsDev(input.modelsDev, m.models_dev_id ?? m.id) : [];
      const before = input.previous?.providers.find((p) => p.id === m.id);
      const previous = before?.models ?? [];
      const probe = nextLiveness(before?.probe, input.liveness?.[m.id]);
      const listed = fresh.length > 0 ? fresh : previous.filter((model) => !model.embedding && !model.media);
      const embeddings = (m.embedding_models ?? []).map((e) =>
        compact({ id: e.id, context_window: e.context_window, embedding: true, dimensions: e.dimensions }),
      );
      const extras: CatalogModel[] = [
        ...embeddings,
        ...(m.media_models ?? []).map((e) => ({ id: e.id, media: e.kind })),
      ];
      const ids = new Set(extras.map((e) => e.id));
      const probed = input.toolProbes?.[m.id] ?? {};
      const lastRun = new Map(previous.map((model) => [model.id, model.tool_calling]));
      const merged: CatalogModel[] = [...listed.filter((model) => !ids.has(model.id)), ...extras];
      const models = merged
        .map((model) => {
          if (model.embedding || model.media) return model;
          const toolCalling = probed[model.id] ?? model.tool_calling ?? lastRun.get(model.id);
          return toolCalling ? { ...model, tool_calling: toolCalling } : model;
        })
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return compact({
        id: m.id,
        name: m.name,
        protocol: m.protocol,
        base_url: m.base_url,
        base_url_params: m.base_url_params?.length ? m.base_url_params : undefined,
        local: m.local === true ? true : undefined,
        auth: compact({ type: m.auth.type, name: m.auth.name, key_url: m.auth.key_url }),
        discovery: { type: m.discovery.type },
        free_tier: m.free_tier,
        data_policy: m.data_policy,
        terms_url: m.terms_url,
        browser: input.probes?.[m.id] ?? m.browser,
        fim: m.fim,
        probe,
        quirks: m.quirks ?? [],
        status: m.status ?? 'unverified',
        models,
      });
    });
  // The same check clients run, so a bad manifest fails the build instead of every client.
  return CatalogSchema.parse({ format: CATALOG_FORMAT, generated_at: input.generatedAt, providers });
}

/** The exact text that is signed and served. */
export const serializeCatalog = (catalog: Catalog): string => JSON.stringify(catalog);
