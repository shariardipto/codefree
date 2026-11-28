// SPDX-License-Identifier: Apache-2.0
// The sync wire format (doc/05-accounts-sync.md, sync): what the hosted API and every client exchange.
// The server only ever sees ciphertext (R2); everything here is metadata.
import { Base64Url, DEFAULT_QUOTAS, EpochMs, Revision, Uuid } from '@codefree/shared';
import { z } from 'zod';

export const WireItem = z.object({
  item_id: Uuid,
  rev: Revision,
  /** Client time in ms; last write wins (ties go to the higher device_id). */
  updated_at: EpochMs,
  deleted: z.boolean(),
  /** base64url ciphertext (doc/06-crypto.md); null for tombstones. */
  ciphertext: Base64Url.nullable(),
  device_id: z.string().min(1).max(64),
});
export type WireItem = z.infer<typeof WireItem>;

export const PullResponse = z.object({
  /** The server revision this page brings the client up to. */
  rev: Revision,
  items: z.array(WireItem),
  /** Another page follows. */
  more: z.boolean(),
  /** The client's `since` predates purged tombstones: drop local synced state and pull again from 0. */
  reset: z.boolean(),
});
export type PullResponse = z.infer<typeof PullResponse>;

/** base64url of a 16 KB item, plus slack. The decoded size is checked exactly on the server. */
const MAX_CIPHERTEXT_CHARS = Math.ceil((DEFAULT_QUOTAS.itemBytes * 4) / 3) + 4;

export const PushItem = z
  .object({
    item_id: Uuid,
    updated_at: EpochMs,
    deleted: z.boolean(),
    ciphertext: Base64Url.max(MAX_CIPHERTEXT_CHARS).nullable(),
  })
  .refine((item) => item.deleted === (item.ciphertext === null), {
    message: 'must be null exactly when the item is deleted',
    path: ['ciphertext'],
  });
export type PushItem = z.infer<typeof PushItem>;

export const PushRequest = z.object({
  items: z
    .array(PushItem)
    .min(1)
    .max(DEFAULT_QUOTAS.maxItemsPerPush)
    .refine((items) => new Set(items.map((i) => i.item_id)).size === items.length, {
      message: 'each item_id may appear once',
    }),
});
export type PushRequest = z.infer<typeof PushRequest>;

export const PushResult = z.object({
  item_id: Uuid,
  /** ok: stored at `rev`. stale: the server's copy is newer, and comes back as `current`; keep it. */
  status: z.enum(['ok', 'stale']),
  rev: Revision.optional(),
  current: WireItem.optional(),
});
export type PushResult = z.infer<typeof PushResult>;

export const PushResponse = z.object({ rev: Revision, results: z.array(PushResult) });
export type PushResponse = z.infer<typeof PushResponse>;

/** The live message SyncHub sends after another device pushed (doc/05, live updates). */
export const LiveMessage = z.object({ t: z.literal('rev'), rev: Revision });
