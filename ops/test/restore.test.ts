// SPDX-License-Identifier: Apache-2.0
// The restore drill, locally (doc/16-operations.md): an account made through the real API is exported to SQL the
// way `wrangler d1 export` writes it, loaded into a fresh database, and verify.ts passes, opening the test account's
// keys. Damage it, and verify.ts says what's wrong.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createNodeDeps } from '@codefree/api';
import { newKeyEntry } from '@codefree/crypto';
import { serverSchema as s } from '@codefree/db';
import { emptySettings } from '@codefree/sync';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type SqlReader, verifyRestore } from '../restore/verify.js';

// A test-only key-encryption key (ADR-041).
const KEY_ENCRYPTION_KEY = 'k1:Ae6s1Q0V9mHq3xT2bY7cW4nR8pK5jL0dF1gS6hU2vZw';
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
    keyEncryptionKey: KEY_ENCRYPTION_KEY,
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
  const call = (path: string, method: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          authorization: 'Bearer tok-drill',
          'content-type': 'application/json',
          origin: ORIGIN,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
  const connections = ['groq', 'mistral', 'openrouter'].map((provider) => ({
    id: `c-${provider}`,
    provider,
    label: provider,
    enabled: true,
  }));
  expect(
    (
      await call(
        '/api/v1/settings',
        'PUT',
        { settings: { ...emptySettings(), connections } },
        { 'if-match': '"0"' },
      )
    ).status,
  ).toBe(200);
  for (const c of connections)
    expect(
      (await call(`/api/v1/keys/${c.id}`, 'PUT', { key: `sk-drill-${c.provider}-0123456789` })).status,
    ).toBe(200);
  deps.close();
  dump = exportSql(file);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the restore drill', () => {
  it("passes on a clean export, which holds the keys only sealed, and opens the test account's keys", async () => {
    expect(dump).toContain('provider_key');
    expect(dump).not.toContain('sk-drill-');
    const report = await verifyRestore(restored(dump), {
      testAccount: { email: EMAIL, keyEncryptionKey: KEY_ENCRYPTION_KEY },
    });
    expect(report.problems).toEqual([]);
    expect(report).toMatchObject({ ok: true, decrypted: { keys: 3, failed: 0 } });
    expect(report.counts).toMatchObject({ user: 1, user_settings: 1, provider_key: 3 });
  });

  it('reports a wrong key, broken links, a damaged document and a damaged key', async () => {
    expect(
      (
        await verifyRestore(restored(dump), {
          testAccount: { email: EMAIL, keyEncryptionKey: newKeyEntry('k1') },
        })
      ).problems,
    ).toEqual(["test account: 3 of 3 keys didn't open"]);

    const damaged = restored(dump);
    damaged.db.exec("DELETE FROM session WHERE id = 's-drill'");
    damaged.db.exec(`UPDATE user_settings SET document = '{"format":1,"connections":"x"}'`);
    damaged.db.exec("UPDATE provider_key SET sealed = 'k1.AQID' WHERE ref = 'c-groq'");
    const report = await verifyRestore(damaged, {
      testAccount: { email: EMAIL, keyEncryptionKey: KEY_ENCRYPTION_KEY },
    });
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual(
      expect.arrayContaining([
        'foreign key: a device row points at a missing session',
        expect.stringMatching(/^user_settings for u-drill: /),
        "test account: 1 of 3 keys didn't open",
      ]),
    );

    const partial = restored(dump);
    partial.db.exec('DROP TABLE audit_log');
    expect((await verifyRestore(partial)).problems).toEqual(['missing table audit_log']);
  });
});
