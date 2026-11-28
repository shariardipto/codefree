// SPDX-License-Identifier: Apache-2.0
// The sync wire format (doc/05-accounts-sync.md, sync): what the hosted API and every client exchange.
// The server only ever sees ciphertext (R2); everything here is metadata.
import { Base64Url, EpochMs, Revision, Uuid } from '@codefree/shared';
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
