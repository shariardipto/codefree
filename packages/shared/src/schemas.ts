// SPDX-License-Identifier: Apache-2.0
// Shared Zod primitives used at every boundary (doc/12-repo.md, code conventions).
import { z } from 'zod';

export const Uuid = z.uuid();
/** Unix epoch milliseconds. */
export const EpochMs = z.number().int().nonnegative();
/** base64url without padding. */
export const Base64Url = z.string().regex(/^[A-Za-z0-9_-]*$/, 'expected base64url');

/** Device kinds (doc/08-data-api.md, device table). */
export const DeviceKind = z.enum(['web', 'cli', 'vscode', 'desktop']);
export type DeviceKind = z.infer<typeof DeviceKind>;

/** Session scopes (doc/05-accounts-sync.md, scopes). */
export const Scope = z.enum(['account', 'devices', 'sync']);
export type Scope = z.infer<typeof Scope>;

/** Hosted quotas (doc/05-accounts-sync.md, quotas). Configurable; these are the defaults. */
export const DEFAULT_QUOTAS = {
  devicesPerUser: 10,
  /** Reads (the app start, settings), and writes counted apart: a per-minute burst limit (Q4; ADR-023). */
  pullsPerUserPerMinute: 20,
  newAccountsPerIpPerDay: 5,
} as const;
