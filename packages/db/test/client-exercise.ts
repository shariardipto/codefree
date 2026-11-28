// SPDX-License-Identifier: Apache-2.0
// The client schema's CRUD checks, written with node:assert so the same code runs under Vitest (better-sqlite3)
// and under Bun (bun:sqlite, which the CLI uses).
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import * as c from '../src/client/schema.js';

// biome-ignore lint/suspicious/noExplicitAny: works across the bun:sqlite and better-sqlite3 drivers.
type AnyDb = BaseSQLiteDatabase<any, any, any>;

export async function exerciseClientSchema(db: AnyDb): Promise<void> {
  const t = 1_795_900_000_000;

  await db.insert(c.meta).values([
    { key: 'device_id', value: 'dev-1' },
    { key: 'last_rev', value: 42 },
  ]);
  const meta = await db.select().from(c.meta);
  assert.deepEqual(Object.fromEntries(meta.map((m) => [m.key, m.value])), {
    device_id: 'dev-1',
    last_rev: 42,
  });

  // Connections and their encrypted credentials; deleting the connection removes them.
  await db.insert(c.connection).values({
    id: 'conn-1',
    providerId: 'groq',
    label: 'Groq',
    enabledModels: ['llama-3.3-70b'],
    discovery: { models: 12 },
    updatedAt: t,
  });
  await db.insert(c.credential).values({
    id: 'cred-1',
    connectionId: 'conn-1',
    secretEnc: 'AQ-encrypted',
    keySource: 'vault',
    hint: 'x9Qz',
    updatedAt: t,
  });
  const [conn] = await db.select().from(c.connection).where(eq(c.connection.id, 'conn-1'));
  assert.deepEqual(conn?.enabledModels, ['llama-3.3-70b']);
  assert.deepEqual(conn?.discovery, { models: 12 });
  await db.update(c.credential).set({ hint: 'abcd' }).where(eq(c.credential.id, 'cred-1'));
  assert.equal((await db.select().from(c.credential))[0]?.hint, 'abcd');
  await db.delete(c.connection).where(eq(c.connection.id, 'conn-1'));
  assert.equal((await db.select().from(c.credential)).length, 0);

  // Profiles: unique names, ordered models, cascade.
  await db
    .insert(c.profile)
    .values({ id: 'p1', name: 'coding', mode: 'pinned', strategy: 'ordered', updatedAt: t });
  await assert.rejects(async () => {
    await db.insert(c.profile).values({ id: 'p2', name: 'coding', mode: 'auto', updatedAt: t });
  });
  await db.insert(c.profileModel).values([
    { profileId: 'p1', position: 1, model: 'b' },
    { profileId: 'p1', position: 0, model: 'a', weight: 0.5 },
  ]);
  const models = await db.select().from(c.profileModel).orderBy(c.profileModel.position);
  assert.deepEqual(
    models.map((m) => m.model),
    ['a', 'b'],
  );
  await db.delete(c.profile).where(eq(c.profile.id, 'p1'));
  assert.equal((await db.select().from(c.profileModel)).length, 0);

  // Synced records and the outbox: removing a record clears its outbox entry.
  await db.insert(c.syncRecord).values({ itemId: 'i1', updatedAt: t, ciphertext: 'AQID', deviceId: 'dev-1' });
  await db.insert(c.outbox).values({ itemId: 'i1', seq: 1 });
  await db.delete(c.syncRecord).where(eq(c.syncRecord.itemId, 'i1'));
  assert.equal((await db.select().from(c.outbox)).length, 0);

  // Local-only tables.
  await db.insert(c.usageLog).values([
    { at: t, provider: 'groq', model: 'm', inputTokens: 10, outputTokens: 5, latencyMs: 300 },
    { at: t + 1, provider: 'groq', model: 'm', errorKind: 'rate_limited' },
  ]);
  const usage = await db.select().from(c.usageLog).orderBy(c.usageLog.at);
  assert.deepEqual(
    usage.map((u) => [u.id, u.errorKind]),
    [
      [1, null],
      [2, 'rate_limited'],
    ],
  );
  await db.insert(c.chat).values({ id: 'ch1', createdAt: t, updatedAt: t });
  await db
    .insert(c.chatMessage)
    .values({ id: 'm1', chatId: 'ch1', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: t });
  await db.delete(c.chat).where(eq(c.chat.id, 'ch1'));
  assert.equal((await db.select().from(c.chatMessage)).length, 0);
  await db.insert(c.localToken).values({ hash: 'h', tool: 'claude-code', scopes: ['gateway'], createdAt: t });
  await db.insert(c.routerState).values({ id: 'health', snapshot: { version: 1 }, savedAt: t });
  await db.insert(c.catalogCache).values({ id: 'catalog', etag: 'W/"1"', body: '{}', fetchedAt: t });
  await db
    .insert(c.setting)
    .values({ key: 'routing.default_profile', scope: 'routing', value: 'coding', updatedAt: t });
  await db
    .insert(c.modelAlias)
    .values({ name: 'sonnet', targetKind: 'profile', target: 'coding', updatedAt: t });
  await db
    .insert(c.mcpServer)
    .values({ id: 'mcp1', name: 'files', config: { transport: 'stdio' }, updatedAt: t });
  assert.equal((await db.select().from(c.modelAlias))[0]?.target, 'coding');
}
