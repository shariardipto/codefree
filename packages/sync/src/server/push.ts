// SPDX-License-Identifier: Apache-2.0
// Server side of push (doc/05-accounts-sync.md, sync). REVIEW REQUIRED. Every query filters by the caller's user id.
//
// One atomic batch writes the accepted items and the counter. Two rules hold even under concurrent pushes:
//  - revisions come from the counter inside the batch, so no two items ever share a rev;
//  - the upsert itself enforces last-write-wins, so a racing push can never overwrite a newer item. An upsert that
//    didn't apply returns no row and is reported as stale.
import { fromBase64Url } from '@codefree/crypto/encoding';
import { runAtomic, type ServerDb, serverSchema as s, windowStartOf } from '@codefree/db';
import { CodefreeError, DEFAULT_QUOTAS } from '@codefree/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { newerThan } from '../conflict.js';
import type { PushItem, PushResult } from '../wire.js';
import { counterOf, toWireItem } from './pull.js';

const HOUR_MS = 60 * 60 * 1000;
/** Clients' clocks drift; an item may claim to be at most this far in the future. */
export const MAX_CLOCK_SKEW_MS = HOUR_MS;

export interface PushLimits {
  itemsPerUser: number;
  storageBytesPerUser: number;
  itemBytes: number;
  pushesPerHour: number;
}

export const DEFAULT_PUSH_LIMITS: PushLimits = {
  itemsPerUser: DEFAULT_QUOTAS.itemsPerUser,
  storageBytesPerUser: DEFAULT_QUOTAS.storageBytesPerUser,
  itemBytes: DEFAULT_QUOTAS.itemBytes,
  pushesPerHour: DEFAULT_QUOTAS.pushesPerUserPerHour,
};

export interface PushOutcome {
  /** The user's revision after this push. */
  rev: number;
  results: PushResult[];
  /** At least one item was stored; other devices should be told. */
  changed: boolean;
}

export async function pushItems(
  db: ServerDb,
  input: { userId: string; deviceId: string; items: PushItem[]; now: number; limits?: PushLimits },
): Promise<PushOutcome> {
  const { userId, deviceId, items, now } = input;
  const limits = input.limits ?? DEFAULT_PUSH_LIMITS;

  const decoded = items.map((item) => {
    if (item.updated_at > now + MAX_CLOCK_SKEW_MS) {
      throw new CodefreeError('invalid_request', `updated_at: item ${item.item_id} is in the future.`);
    }
    const bytes = item.ciphertext === null ? null : fromBase64Url(item.ciphertext);
    if (bytes && bytes.length > limits.itemBytes) {
      throw new CodefreeError('item_too_large', `Item ${item.item_id} is over ${limits.itemBytes} bytes.`);
    }
    return { ...item, bytes, size: bytes?.length ?? 0 };
  });

  const counter = await counterOf(db, userId);
  const hour = windowStartOf(now, HOUR_MS);
  const pushesThisHour = counter.pushWindowStart === hour ? counter.pushes : 0;
  if (pushesThisHour >= limits.pushesPerHour) {
    throw new CodefreeError('rate_limited', 'Too many pushes this hour.', {
      retryAfter: Math.max(1, Math.ceil((hour + HOUR_MS - now) / 1000)),
    });
  }

  const ids = decoded.map((i) => i.item_id);
  const stored = new Map(
    (
      await db
        .select()
        .from(s.syncItem)
        .where(and(eq(s.syncItem.userId, userId), inArray(s.syncItem.itemId, ids)))
    ).map((row) => [row.itemId, row]),
  );

  const results = new Map<string, PushResult>();
  const candidates: typeof decoded = [];
  let itemDelta = 0;
  let byteDelta = 0;
  for (const item of decoded) {
    const current = stored.get(item.item_id);
    const incoming = { updated_at: item.updated_at, device_id: deviceId };
    if (current && !newerThan(incoming, { updated_at: current.updatedAt, device_id: current.deviceId })) {
      results.set(item.item_id, { item_id: item.item_id, status: 'stale', current: toWireItem(current) });
      continue;
    }
    candidates.push(item);
    itemDelta += (item.deleted ? 0 : 1) - (current && !current.deleted ? 1 : 0);
    byteDelta += item.size - (current?.size ?? 0);
  }

  if (candidates.length === 0) {
    return { rev: counter.rev, results: ids.map((id) => results.get(id) as PushResult), changed: false };
  }
  if (itemDelta > 0 && counter.items + itemDelta > limits.itemsPerUser) {
    throw new CodefreeError('quota_exceeded', `This account can sync at most ${limits.itemsPerUser} items.`);
  }
  if (byteDelta > 0 && counter.bytes + byteDelta > limits.storageBytesPerUser) {
    throw new CodefreeError(
      'quota_exceeded',
      `This account can sync at most ${limits.storageBytesPerUser} bytes.`,
    );
  }

  const counterRev = sql`(select ${s.syncCounter.rev} from ${s.syncCounter} where ${s.syncCounter.userId} = ${userId})`;
  const upserts = candidates.map((item, k) =>
    db
      .insert(s.syncItem)
      .values({
        userId,
        itemId: item.item_id,
        rev: sql`${counterRev} + ${k + 1}`,
        updatedAt: item.updated_at,
        deleted: item.deleted,
        size: item.size,
        ciphertext: item.bytes,
        deviceId,
      })
      .onConflictDoUpdate({
        target: [s.syncItem.userId, s.syncItem.itemId],
        set: {
          rev: sql`excluded.rev`,
          updatedAt: sql`excluded.updated_at`,
          deleted: sql`excluded.deleted`,
          size: sql`excluded.size`,
          ciphertext: sql`excluded.ciphertext`,
          deviceId: sql`excluded.device_id`,
        },
        // Last write wins, decided inside the write so a concurrent push can't be overwritten.
        setWhere: sql`excluded.updated_at > ${s.syncItem.updatedAt} or (excluded.updated_at = ${s.syncItem.updatedAt} and excluded.device_id > ${s.syncItem.deviceId})`,
      })
      .returning({ itemId: s.syncItem.itemId, rev: s.syncItem.rev }),
  );
  const outcome = await runAtomic(db, [
    db.insert(s.syncCounter).values({ userId }).onConflictDoNothing(),
    ...upserts,
    db
      .update(s.syncCounter)
      .set({
        rev: sql`${s.syncCounter.rev} + ${candidates.length}`,
        items: sql`${s.syncCounter.items} + ${itemDelta}`,
        bytes: sql`${s.syncCounter.bytes} + ${byteDelta}`,
        pushWindowStart: hour,
        pushes: pushesThisHour + 1,
      })
      .where(eq(s.syncCounter.userId, userId))
      .returning({ rev: s.syncCounter.rev }),
  ]);

  const applied = outcome.slice(1, 1 + upserts.length) as Array<Array<{ itemId: string; rev: number }>>;
  const raced: string[] = [];
  candidates.forEach((item, k) => {
    const row = applied[k]?.[0];
    if (row) results.set(item.item_id, { item_id: item.item_id, status: 'ok', rev: row.rev });
    else raced.push(item.item_id);
  });
  if (raced.length > 0) {
    const winners = await db
      .select()
      .from(s.syncItem)
      .where(and(eq(s.syncItem.userId, userId), inArray(s.syncItem.itemId, raced)));
    for (const row of winners) {
      results.set(row.itemId, { item_id: row.itemId, status: 'stale', current: toWireItem(row) });
    }
  }
  const [after] = outcome.at(-1) as Array<{ rev: number }>;
  return {
    rev: after?.rev ?? counter.rev,
    results: ids.map((id) => results.get(id) as PushResult),
    changed: raced.length < candidates.length,
  };
}
