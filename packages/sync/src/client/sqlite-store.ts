// SPDX-License-Identifier: Apache-2.0
// SyncStore over the client SQLite schema (bun:sqlite in the CLI). REVIEW REQUIRED.
import { runAtomic } from '@codefree/db';
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import { asc, eq, sql } from 'drizzle-orm';
import type { LocalRecord, SyncStore } from './engine.js';

const LAST_REV = 'last_rev';

type RecordRow = typeof c.syncRecord.$inferSelect;
const toRecord = (row: RecordRow): LocalRecord => ({
  item_id: row.itemId,
  updated_at: row.updatedAt,
  deleted: row.deleted,
  ciphertext: row.ciphertext,
  device_id: row.deviceId,
});

export class SqliteSyncStore implements SyncStore {
  constructor(private readonly db: ClientDb) {}

  async lastRev(): Promise<number> {
    const [row] = await this.db.select().from(c.meta).where(eq(c.meta.key, LAST_REV));
    return typeof row?.value === 'number' ? row.value : 0;
  }

  async setLastRev(rev: number): Promise<void> {
    await this.db
      .insert(c.meta)
      .values({ key: LAST_REV, value: rev })
      .onConflictDoUpdate({ target: c.meta.key, set: { value: rev } });
  }

  async get(itemId: string) {
    const [row] = await this.db
      .select({ record: c.syncRecord, seq: c.outbox.seq })
      .from(c.syncRecord)
      .leftJoin(c.outbox, eq(c.outbox.itemId, c.syncRecord.itemId))
      .where(eq(c.syncRecord.itemId, itemId));
    return row ? { record: toRecord(row.record), pending: row.seq !== null } : undefined;
  }

  async put(record: LocalRecord, pending: boolean): Promise<void> {
    const row = {
      itemId: record.item_id,
      updatedAt: record.updated_at,
      deleted: record.deleted,
      ciphertext: record.ciphertext,
      deviceId: record.device_id,
    };
    const nextSeq = sql`(select coalesce(max(${c.outbox.seq}), 0) + 1 from ${c.outbox})`;
    await runAtomic(this.db, [
      this.db.insert(c.syncRecord).values(row).onConflictDoUpdate({ target: c.syncRecord.itemId, set: row }),
      pending
        ? this.db
            .insert(c.outbox)
            .values({ itemId: record.item_id, seq: nextSeq })
            .onConflictDoUpdate({ target: c.outbox.itemId, set: { seq: nextSeq } })
        : this.db.delete(c.outbox).where(eq(c.outbox.itemId, record.item_id)),
    ]);
  }

  async pending(limit: number): Promise<LocalRecord[]> {
    const rows = await this.db
      .select({ record: c.syncRecord })
      .from(c.outbox)
      .innerJoin(c.syncRecord, eq(c.syncRecord.itemId, c.outbox.itemId))
      .orderBy(asc(c.outbox.seq))
      .limit(limit);
    return rows.map((r) => toRecord(r.record));
  }

  async clear(): Promise<void> {
    await runAtomic(this.db, [this.db.delete(c.outbox), this.db.delete(c.syncRecord)]);
  }

  async markAllPending(): Promise<void> {
    await this.db.run(
      sql`insert into ${c.outbox} (item_id, seq)
          select ${c.syncRecord.itemId}, (select coalesce(max(seq), 0) from ${c.outbox}) + row_number() over (order by ${c.syncRecord.updatedAt})
          from ${c.syncRecord}
          where ${c.syncRecord.itemId} not in (select item_id from ${c.outbox})`,
    );
  }
}
