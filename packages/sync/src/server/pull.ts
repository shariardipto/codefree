// SPDX-License-Identifier: Apache-2.0
// Server side of pull (doc/05-accounts-sync.md, sync). REVIEW REQUIRED. Every query filters by the caller's user id.
import { toBase64Url } from '@codefree/crypto/encoding';
import { type ServerDb, serverSchema as s } from '@codefree/db';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { PullResponse, WireItem } from '../wire.js';

type ItemRow = typeof s.syncItem.$inferSelect;

export function toWireItem(row: ItemRow): WireItem {
  return {
    item_id: row.itemId,
    rev: row.rev,
    updated_at: row.updatedAt,
    deleted: row.deleted,
    ciphertext: row.ciphertext ? toBase64Url(row.ciphertext) : null,
    device_id: row.deviceId,
  };
}

export async function counterOf(db: ServerDb, userId: string) {
  const [row] = await db.select().from(s.syncCounter).where(eq(s.syncCounter.userId, userId)).limit(1);
  return row ?? { userId, rev: 0, items: 0, bytes: 0, purgedRev: 0, pushWindowStart: 0, pushes: 0 };
}

/** Changes after `since`, oldest first, at most `limit` (one indexed range read). */
export async function pullChanges(
  db: ServerDb,
  userId: string,
  since: number,
  limit: number,
): Promise<PullResponse> {
  const counter = await counterOf(db, userId);
  if (since > 0 && since < counter.purgedRev)
    return { rev: counter.rev, items: [], more: false, reset: true };
  const rows = await db
    .select()
    .from(s.syncItem)
    .where(and(eq(s.syncItem.userId, userId), gt(s.syncItem.rev, since)))
    .orderBy(asc(s.syncItem.rev))
    .limit(limit + 1);
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  const last = page.at(-1);
  return { rev: more && last ? last.rev : counter.rev, items: page.map(toWireItem), more, reset: false };
}
