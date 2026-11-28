// SPDX-License-Identifier: Apache-2.0
// Shared Zod primitives used at every boundary (doc/12-repo.md, code conventions).
import { z } from 'zod';

export const Uuid = z.uuid();
/** Per-user revision counter assigned by the server (doc/05-accounts-sync.md). */
export const Revision = z.number().int().nonnegative();
/** Unix epoch milliseconds. */
export const EpochMs = z.number().int().nonnegative();
/** base64url without padding. */
export const Base64Url = z.string().regex(/^[A-Za-z0-9_-]*$/, 'expected base64url');

/** Sync item kinds (doc/05-accounts-sync.md, sync). */
export const ItemKind = z.enum([
  'connection',
  'credential',
  'profile',
  'alias',
  'routing',
  'agent_settings',
  'mcp_server',
  'preference',
]);
export type ItemKind = z.infer<typeof ItemKind>;

/** Device kinds (doc/08-data-api.md, device table). */
export const DeviceKind = z.enum(['web', 'cli', 'vscode', 'desktop']);
export type DeviceKind = z.infer<typeof DeviceKind>;

/** Session scopes (doc/05-accounts-sync.md, scopes). */
export const Scope = z.enum(['account', 'devices', 'sync']);
export type Scope = z.infer<typeof Scope>;

/** Hosted quotas (doc/05-accounts-sync.md, quotas). Configurable; these are the defaults. */
export const DEFAULT_QUOTAS = {
  itemsPerUser: 300,
  itemBytes: 16 * 1024,
  storageBytesPerUser: 256 * 1024,
  devicesPerUser: 10,
  pushesPerUserPerHour: 120,
  /** Burst limit through the platform rate limiter (Q4: per minute, not per hour). */
  pullsPerUserPerMinute: 20,
  newAccountsPerIpPerDay: 5,
  maxItemsPerPush: 50,
  maxItemsPerPull: 200,
} as const;
