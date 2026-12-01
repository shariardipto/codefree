// SPDX-License-Identifier: Apache-2.0
// The catalog format (doc/04-gateway.md, catalog). Clients check the signature first, then this shape.
// Unknown fields are dropped, so older clients read newer catalogs of the same format.
import { z } from 'zod';

export const CATALOG_FORMAT = 1;

const price = z.number().nonnegative().finite();

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().positive();

/** Size classes, best first: Auto orders free models by class, then by score (ADR-048). */
export const SIZE_CLASSES = ['frontier', 'large', 'medium', 'small'] as const;
export const SizeClassSchema = z.enum(SIZE_CLASSES);

/** A free plan's published limits. */
export const FreeLimitsSchema = z.object({
  rpm: count.optional(),
  rph: count.optional(),
  rpd: count.optional(),
  tpm: count.optional(),
  tph: count.optional(),
  tpd: count.optional(),
  requests_per_month: count.optional(),
  tokens_per_month: count.optional(),
});

/**
 * One provider's entry in the reviewed free list (ADR-045, ADR-046), written from the provider's own pages.
 *   kind  model: a separate free model or a zero price, never billed;
 *         plan:  the same model is billed once billing is on, so it needs a billing note.
 *   rule  all: every model; zero-price: input and output priced 0; named: `ids` (`*` matches anything).
 */
export const FreeRuleSchema = z
  .object({
    kind: z.enum(['model', 'plan']),
    rule: z.enum(['all', 'zero-price', 'named']),
    ids: z.array(z.string().min(1)).optional(),
    exclude: z.array(z.string().min(1)).optional(),
    sizes: z.partialRecord(SizeClassSchema, z.array(z.string().min(1))).optional(),
    limits: FreeLimitsSchema.optional(),
    model_limits: z.record(z.string(), FreeLimitsSchema).optional(),
    /** Response headers that report the key's limits, for the paid-plan warning. */
    limit_headers: z.partialRecord(FreeLimitsSchema.keyof(), z.string().min(1)).optional(),
    keyless: z.boolean().optional(),
    billing_note: z.string().min(1).optional(),
    note: z.string().min(1).optional(),
    source: z.array(z.url({ protocol: /^https$/ })).min(1),
    checked: day,
  })
  .refine((r) => r.rule !== 'named' || (r.ids?.length ?? 0) > 0, { message: 'a named rule lists its ids' })
  .refine((r) => r.kind !== 'plan' || r.billing_note !== undefined, {
    message: 'a free plan needs a billing note',
  });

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
      checked: day,
    })
    .optional(),
  /** A media model: images, speech or transcription. */
  media: z.enum(['image', 'speech', 'transcription']).optional(),
  /** An embedding model (POST /embeddings), and its vector size. */
  embedding: z.boolean().optional(),
  dimensions: z.number().int().positive().optional(),
  open_weights: z.boolean().optional(),
  /** Free by the free list: how it stays free. Absent: paid or unknown, so hidden (ADR-045). */
  free: z.enum(['model', 'plan']).optional(),
  size: SizeClassSchema.optional(),
  /** The nightly free-model probe's last answer: `paid` hides the model until a later probe says `ok`. */
  free_check: z.object({ status: z.enum(['ok', 'paid']), checked: day }).optional(),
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
  /** The provider's free-list rule, so the server and clients apply it to live model lists. */
  free: FreeRuleSchema.optional(),
  data_policy: z
    .object({
      trains_on_inputs: z.boolean().optional(),
      retention_days: z.number().optional(),
      source: z.string(),
    })
    .optional(),
  terms_url: z.string().optional(),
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
export type FreeRule = z.infer<typeof FreeRuleSchema>;
export type FreeLimits = z.infer<typeof FreeLimitsSchema>;
export type SizeClass = z.infer<typeof SizeClassSchema>;

/** Parses catalog text whose signature already checked out. Returns null for anything that doesn't fit. */
export function parseCatalog(text: string): Catalog | null {
  try {
    const result = CatalogSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
