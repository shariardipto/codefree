// SPDX-License-Identifier: Apache-2.0
// The vault record (doc/06-crypto.md; doc/08-data-api.md, vault): KDF parameters and two key wraps. The server
// stores them as opaque text and never sees the vault key (R2).
import { assertKdfParams } from '@codefree/crypto/params';
import { runAtomic, serverSchema as s } from '@codefree/db';
import { Base64Url, CodefreeError } from '@codefree/shared';
import { counterOf } from '@codefree/sync/server';
import { and, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { type AppEnv, auditQuery, jsonBody, nowOf, requireCaller } from '../http.js';
import { Confirm, sameEmail } from './account.js';

const KeyVersion = z.number().int().min(1).max(1_000_000);
const Wrap = Base64Url.min(16).max(512);

const PutVault = z.object({
  key_version: KeyVersion,
  /** The version the client last read; null when creating. Guards against overwriting another device's change. */
  previous_key_version: KeyVersion.nullable(),
  kdf: z.object({
    alg: z.literal('argon2id'),
    m: z.number().int(),
    t: z.number().int(),
    p: z.number().int(),
    salt: Base64Url.min(22).max(128),
  }),
  wrap_passphrase: Wrap,
  wrap_recovery: Wrap,
});

const stale = () =>
  new CodefreeError('stale_vault', 'The vault changed on another device. Reload it, then try again.');

export function vaultRoutes(app: Hono<AppEnv>): void {
  app.get('/api/v1/vault', async (c) => {
    const { user } = await requireCaller(c, 'sync');
    const [vault] = await c.var.deps.db
      .select()
      .from(s.vaultKey)
      .where(eq(s.vaultKey.userId, user.id))
      .limit(1);
    if (!vault) throw new CodefreeError('not_found', 'This account has no vault yet.');
    return c.json({
      key_version: vault.keyVersion,
      kdf: vault.kdf,
      wrap_passphrase: vault.wrapPassphrase,
      wrap_recovery: vault.wrapRecovery,
      updated_at: vault.updatedAt,
    });
  });

  // Create (previous null), rewrap (same version) or rotate (version + 1, web only).
  app.put('/api/v1/vault', async (c) => {
    const caller = await requireCaller(c, 'sync');
    const body = await jsonBody(c, PutVault);
    try {
      assertKdfParams(body.kdf);
    } catch {
      throw new CodefreeError('invalid_request', 'kdf: parameters are out of range.');
    }
    const { db } = c.var.deps;
    const now = nowOf(c);
    const userId = caller.user.id;
    const fields = {
      keyVersion: body.key_version,
      kdf: body.kdf,
      wrapPassphrase: body.wrap_passphrase,
      wrapRecovery: body.wrap_recovery,
      updatedAt: now,
    };
    const deviceId = caller.device?.id;

    if (body.previous_key_version === null) {
      if (body.key_version !== 1)
        throw new CodefreeError('invalid_request', 'key_version: a new vault starts at 1.');
      const created = await db
        .insert(s.vaultKey)
        .values({ userId, ...fields })
        .onConflictDoNothing()
        .returning({ v: s.vaultKey.keyVersion });
      if (created.length === 0) throw stale();
      await auditQuery(db, { userId, action: 'vault.create', deviceId, now });
      return c.json({ key_version: body.key_version });
    }

    const rotating = body.key_version !== body.previous_key_version;
    if (rotating) {
      if (body.key_version !== body.previous_key_version + 1) {
        throw new CodefreeError('invalid_request', 'key_version: rotation moves to the next version.');
      }
      if (!caller.permissions.has('account:write')) {
        throw new CodefreeError('forbidden', 'Only a web session can rotate the vault key.');
      }
    }
    // Conditional on the version the client read, so a concurrent change surfaces as stale_vault.
    const updated = await db
      .update(s.vaultKey)
      .set(fields)
      .where(and(eq(s.vaultKey.userId, userId), eq(s.vaultKey.keyVersion, body.previous_key_version)))
      .returning({ v: s.vaultKey.keyVersion });
    if (updated.length === 0) throw stale();
    await auditQuery(db, { userId, action: rotating ? 'vault.rotate' : 'vault.rewrap', deviceId, now });
    return c.json({ key_version: body.key_version });
  });

  // Deletes the vault and every item. A new purge point makes every device drop its synced state (pull `reset`).
  app.post('/api/v1/vault/reset', async (c) => {
    const caller = await requireCaller(c, 'account:delete');
    const { confirm } = await jsonBody(c, Confirm);
    if (!sameEmail(confirm, caller.user.email)) {
      throw new CodefreeError('invalid_request', 'confirm: type the account email to reset the vault.');
    }
    const { db } = c.var.deps;
    const userId = caller.user.id;
    const now = nowOf(c);
    const rev = (await counterOf(db, userId)).rev + 1;
    await runAtomic(db, [
      db.delete(s.syncItem).where(eq(s.syncItem.userId, userId)),
      db.delete(s.vaultKey).where(eq(s.vaultKey.userId, userId)),
      db
        .insert(s.syncCounter)
        .values({ userId, rev, items: 0, bytes: 0, purgedRev: rev })
        .onConflictDoUpdate({
          target: s.syncCounter.userId,
          set: { rev, items: 0, bytes: 0, purgedRev: rev },
        }),
      auditQuery(db, { userId, action: 'vault.reset', deviceId: caller.device?.id, now }),
    ]);
    await c.var.deps.liveHub?.notify(userId, rev, caller.device?.id);
    return c.json({ reset: true, rev });
  });
}
