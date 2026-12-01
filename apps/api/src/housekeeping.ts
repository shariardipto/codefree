// SPDX-License-Identifier: Apache-2.0
// The daily housekeeping job (doc/09-hosting.md, what runs where): purges what the retention rules say has expired.
// Runs from the Worker's cron trigger, or a daily timer in the Node server.
import { purgeCountersQuery, runAtomic, type ServerDb, serverSchema as s } from '@codefree/db';
import { and, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { firstKeptMonth } from './routes/usage.js';

const DAY = 24 * 60 * 60 * 1000;
/** Revoked or orphaned device rows stay this long, so the device list can explain recent changes. */
export const DEVICE_RETENTION_MS = 90 * DAY;
/** Expired connect codes and rate windows are kept a little while for debugging. */
const SHORT_RETENTION_MS = 2 * DAY;

export async function runHousekeeping(db: ServerDb, now: number): Promise<void> {
  const tombstoneCutoff = now - s.TOMBSTONE_RETENTION_MS;
  const oldTombstone = and(eq(s.syncItem.deleted, true), lt(s.syncItem.updatedAt, tombstoneCutoff));
  await runAtomic(db, [
    // Record the purge point first, so clients that synced before it know to resync from 0.
    db
      .update(s.syncCounter)
      .set({
        purgedRev: sql`max(${s.syncCounter.purgedRev}, coalesce((select max(${s.syncItem.rev}) from ${s.syncItem} where ${s.syncItem.userId} = ${s.syncCounter.userId} and ${s.syncItem.deleted} = 1 and ${s.syncItem.updatedAt} < ${tombstoneCutoff}), 0))`,
      })
      .where(
        sql`exists (select 1 from ${s.syncItem} where ${s.syncItem.userId} = ${s.syncCounter.userId} and ${s.syncItem.deleted} = 1 and ${s.syncItem.updatedAt} < ${tombstoneCutoff})`,
      ),
    db.delete(s.syncItem).where(oldTombstone),
    db.delete(s.connectCode).where(lt(s.connectCode.expiresAt, now - SHORT_RETENTION_MS)),
    db.delete(s.auditLog).where(lt(s.auditLog.createdAt, now - s.AUDIT_RETENTION_MS)),
    db.delete(s.session).where(lt(s.session.expiresAt, new Date(now))),
    db.delete(s.verification).where(lt(s.verification.expiresAt, new Date(now))),
    db.delete(s.deviceCode).where(lt(s.deviceCode.expiresAt, new Date(now))),
    db
      .delete(s.device)
      .where(and(isNotNull(s.device.revokedAt), lt(s.device.revokedAt, now - DEVICE_RETENTION_MS))),
    db
      .delete(s.device)
      .where(and(isNull(s.device.sessionId), lt(s.device.lastSeenAt, now - DEVICE_RETENTION_MS))),
    purgeCountersQuery(db, now - SHORT_RETENTION_MS),
    // Usage totals: about 90 days (ADR-043), a month row at a time.
    db.delete(s.usageMonth).where(lt(s.usageMonth.month, firstKeptMonth(now))),
  ]);
}
