// SPDX-License-Identifier: Apache-2.0
// API address discovery (doc/09-hosting.md, discovery). R10: this file holds the ONLY default address.
import { z } from 'zod';

/** Built-in fallback used when ops/endpoints.json can't be fetched and nothing is cached (ADR-021). */
export const DEFAULT_API_URL = 'https://codefree.shariardipto.workers.dev';

/** The public repository (ADR-022): the registry's manifests, issues and releases. */
export const REPO_URL = 'https://github.com/shariardipto/codefree';

/** The public repository's latest release, where the CLI installers and binaries are (doc/09-hosting.md). */
export const RELEASES_URL = `${REPO_URL}/releases/latest/download`;

/** Where clients fetch the discovery file. Needs the repo to be public (raw.githubusercontent.com). */
export const DISCOVERY_URL =
  'https://raw.githubusercontent.com/shariardipto/codefree/main/ops/endpoints.json';

const httpsUrl = z.url({ protocol: /^https$/ });
const semver = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'expected a semver version');

export const EndpointsSchema = z.object({
  version: z.literal(1),
  api: httpsUrl,
  catalog: httpsUrl,
  catalog_mirror: httpsUrl,
  min_client: semver,
  notice: z.string().max(500).nullable(),
});

export type Endpoints = z.infer<typeof EndpointsSchema>;

export const DEFAULT_ENDPOINTS: Endpoints = {
  version: 1,
  api: DEFAULT_API_URL,
  catalog: `${DEFAULT_API_URL}/catalog/v1/catalog.json`,
  catalog_mirror: 'https://github.com/shariardipto/codefree/releases/download/catalog-latest/catalog.json',
  min_client: '0.0.0',
  notice: null,
};

/** How long a fetched discovery file stays fresh, and how long API failures last before a re-fetch. */
export const DISCOVERY_TTL_MS = 24 * 60 * 60 * 1000;
export const DISCOVERY_REFETCH_AFTER_FAILURE_MS = 10 * 60 * 1000;

/** Parse an untrusted discovery file; returns null (keep the last good copy) if it is invalid. */
export function parseEndpoints(input: unknown): Endpoints | null {
  const result = EndpointsSchema.safeParse(input);
  return result.success ? result.data : null;
}

/** True when `current` is older than `minimum` (both semver). Pre-release tags are ignored. */
export function isBelowMinClient(current: string, minimum: string): boolean {
  const parse = (v: string) =>
    v
      .split('-')[0]
      ?.split('.')
      .map((n) => Number.parseInt(n, 10)) ?? [];
  const a = parse(current);
  const b = parse(minimum);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}
