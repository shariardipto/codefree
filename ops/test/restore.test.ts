// SPDX-License-Identifier: Apache-2.0
// The restore drill, locally (doc/16-operations.md): an account made through the real API is exported to SQL the
// way `wrangler d1 export` writes it, loaded into a fresh database, and verify.ts passes, decrypting the test
// account. Damage it, and verify.ts says what's wrong.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createNodeDeps } from '@codefree/api';
import { createVault, importVaultKey } from '@codefree/crypto';
import { serverSchema as s } from '@codefree/db';
import { encryptItemData } from '@codefree/sync';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type SqlReader, verifyRestore } from '../restore/verify.js';

const PASSPHRASE = 'drill passphrase for the test account';
const EMAIL = 'restore-drill@example.com';
const ORIGIN = 'http://localhost:8787';
const dir = mkdtempSync(join(tmpdir(), 'codefree-drill-'));
let dump = '';

/** SQL text like `wrangler d1 export`: the schema, then INSERTs with blobs as X'…' literals. */
function exportSql(file: string): string {
  const db = new Database(file, { readonly: true });
  const literal = (v: unknown) =>
    v === null
      ? 'NULL'
      : typeof v === 'number' || typeof v === 'bigint'
        ? String(v)
        : Buffer.isBuffer(v)
          ? `X'${v.toString('hex')}'`
          : `'${String(v).replace(/'/g, "''")}'`;
  const lines = ['PRAGMA defer_foreign_keys=TRUE;'];
  const tables = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
    )
    .all() as Array<{ name: string; sql: string }>;
  for (const t of tables) lines.push(`${t.sql};`);
  for (const t of tables) {
    for (const row of db.prepare(`SELECT * FROM "${t.name}"`).all() as Array<Record<string, unknown>>) {
      const cols = Object.keys(row);
      lines.push(
        `INSERT INTO "${t.name}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES(${cols.map((c) => literal(row[c])).join(',')});`,
      );
    }
  }
  for (const i of db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
    .all() as Array<{ sql: string }>)
    lines.push(`${i.sql};`);
  db.close();
  return lines.join('\n');
}

function restored(sql: string): SqlReader & { db: Database.Database } {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF'); // as the sqlite3 shell loads an export; verify.ts checks them afterwards
  db.exec(sql);
  return { db, all: <T>(q: string, ...params: unknown[]) => db.prepare(q).all(...params) as T[] };
}

beforeAll(async () => {
  const file = join(dir, 'live.db');
  const deps = createNodeDeps({
    dbPath: file,
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: ORIGIN,
  });
  const app = createApp(() => deps);
  const now = new Date();
  await deps.db.insert(s.user).values({
    id: 'u-drill',
    name: 'Drill',
    email: EMAIL,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await deps.db.insert(s.session).values({
    id: 's-drill',
    userId: 'u-drill',
    token: 'tok-drill',
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: now,
    updatedAt: now,
  });
  await deps.db.insert(s.device).values({
    id: 'dev-drill',
    userId: 'u-drill',
    sessionId: 's-drill',
    kind: 'web',
    name: 'Browser',
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
  });
  const call = (path: string, method: string, body: unknown) =>
    app.request(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: { authorization: 'Bearer tok-drill', 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify(body),
      }),
    );
  const vault = await createVault('u-drill', PASSPHRASE);
  expect((await call('/api/v1/vault', 'PUT', { ...vault.record, previous_key_version: null })).status).toBe(
    200,
  );
  const keys = { key: await importVaultKey(vault.vaultKey), userId: 'u-drill', keyVersion: 1 };
  const items = [];
  for (const label of ['Groq', 'Mistral', 'Local']) {
    const id = crypto.randomUUID();
    items.push({
      item_id: id,
      updated_at: Date.now(),
      deleted: false,
      ciphertext: await encryptItemData(keys, id, 'connection', { provider: 'groq', label, models: [] }),
    });
  }
  expect((await call('/api/v1/sync/push', 'POST', { items })).status).toBe(200);
  deps.close();
  dump = exportSql(file);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the restore drill', () => {
  it('passes on a clean export and decrypts the test account', async () => {
    const report = await verifyRestore(restored(dump), {
      testAccount: { email: EMAIL, passphrase: PASSPHRASE },
    });
    expect(report.problems).toEqual([]);
    expect(report).toMatchObject({ ok: true, decrypted: { items: 3, failed: 0 } });
    expect(report.counts).toMatchObject({ user: 1, vault_key: 1, sync_item: 3, sync_counter: 1 });
  });

  it('reports a wrong passphrase, broken links, counters that disagree, and damaged items', async () => {
    expect(
      (await verifyRestore(restored(dump), { testAccount: { email: EMAIL, passphrase: 'not it at all' } }))
        .problems,
    ).toEqual(["test account: the passphrase didn't unlock its vault"]);

    const damaged = restored(dump);
    damaged.db.exec("DELETE FROM session WHERE id = 's-drill'");
    damaged.db.exec("UPDATE sync_counter SET items = 7 WHERE user_id = 'u-drill'");
    damaged.db.exec(
      "UPDATE sync_item SET ciphertext = X'0102030405' WHERE rowid = (SELECT min(rowid) FROM sync_item)",
    );
    const report = await verifyRestore(damaged, { testAccount: { email: EMAIL, passphrase: PASSPHRASE } });
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual(
      expect.arrayContaining([
        'foreign key: a device row points at a missing session',
        'sync_counter for u-drill: 7 items counted, 3 stored',
        "test account: 1 items didn't decrypt",
      ]),
    );

    const partial = restored(dump);
    partial.db.exec('DROP TABLE audit_log');
    expect((await verifyRestore(partial)).problems).toEqual(['missing table audit_log']);
  });
});
