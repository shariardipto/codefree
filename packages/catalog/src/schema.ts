// SPDX-License-Identifier: Apache-2.0
// The catalog format (doc/04-gateway.md, catalog). Clients check the signature first, then this shape.
// Unknown fields are dropped, so older clients read newer catalogs of the same format.
import { z } from 'zod';

export const CATALOG_FORMAT = 1;

const price = z.number().nonnegative().finite();

export const CatalogModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  context_window: z.number().int().positive().optional(),
  max_output: z.number().int().positive().optional(),
  tools: z.boolean().optional(),
  vision: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  /** The weekly tool-calling probe's last result (ADR-028). */
  tool_calling: z
    .object({
      status: z.enum(['verified', 'recovered', 'broken']),
      checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .optional(),
  /** A media model: images, speech or transcription. */
  media: z.enum(['image', 'speech', 'transcription']).optional(),
  /** An embedding model (POST /embeddings), and its vector size. */
  embedding: z.boolean().optional(),
  dimensions: z.number().int().positive().optional(),
  open_weights: z.boolean().optional(),
  /** USD per million tokens. */
  pricing: z
    .object({
      input: price.optional(),
      output: price.optional(),
      cache_read: price.optional(),
      cache_write: price.optional(),
    })
    .optional(),
});

export const BrowserSchema = z.object({
  cors: z.boolean(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  verified: z.string(),
});

export const CatalogProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Clients skip providers whose protocol they don't implement. */
  protocol: z.string(),
  base_url: z.string(),
  base_url_params: z.array(z.string()).optional(),
  local: z.boolean().optional(),
  auth: z.object({ type: z.string(), name: z.string().optional(), key_url: z.string().optional() }),
  discovery: z.object({ type: z.string() }),
  /** Fill in the middle: the style, and the models that do it (all of them when absent). */
  fim: z
    .object({ style: z.enum(['suffix', 'mistral', 'deepseek']), models: z.array(z.string()).optional() })
    .optional(),
  /** The nightly probe's last result: a provider that failed it is disabled until it passes (doc/04, catalog). */
  probe: z
    .object({
      ok: z.boolean(),
      checked: z.string(),
      detail: z.string().optional(),
      since: z.string().optional(),
    })
    .optional(),
  free_tier: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
  data_policy: z
    .object({
      trains_on_inputs: z.boolean().optional(),
      retention_days: z.number().optional(),
      source: z.string(),
    })
    .optional(),
  terms_url: z.string().optional(),
  browser: BrowserSchema.optional(),
  quirks: z.array(z.string()),
  status: z.enum(['unverified', 'verified']),
  models: z.array(CatalogModelSchema),
});

export const CatalogSchema = z.object({
  format: z.literal(CATALOG_FORMAT),
  generated_at: z.string(),
  providers: z.array(CatalogProviderSchema),
});

export type Catalog = z.infer<typeof CatalogSchema>;
export type CatalogProvider = z.infer<typeof CatalogProviderSchema>;
export type CatalogModel = z.infer<typeof CatalogModelSchema>;
export type BrowserSupport = z.infer<typeof BrowserSchema>;

/** Parses catalog text whose signature already checked out. Returns null for anything that doesn't fit. */
export function parseCatalog(text: string): Catalog | null {
  try {
    const result = CatalogSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
