// SPDX-License-Identifier: Apache-2.0
// The restore drill's check (doc/16-operations.md, backups). REVIEW REQUIRED (ops/backup). Run it on a database
// restored from a backup export:
//   RESTORE_KEY_ENCRYPTION_KEY=… pnpm --filter @codefree/ops verify-restore --db restored.db --email test-account@…
// It checks SQLite's integrity and foreign keys, that every table is there and every settings document is valid, and,
// with the Worker's KEY_ENCRYPTION_KEY, that a test account's provider keys open. It prints a report and exits 1 on
// problems.
import { openSecret, parseKeyring } from '@codefree/crypto';
import { checkSettings } from '@codefree/sync';

/** The little of a SQLite driver this needs: better-sqlite3 in tests, bun:sqlite from the command line. */
export interface SqlReader {
  all<T>(sql: string, ...params: unknown[]): T[];
}

export const REQUIRED_TABLES = [
  'user',
  'session',
  'account',
  'verification',
  'device_code',
  'device',
  'connect_code',
  'user_settings',
  'provider_key',
  'usage_month',
  'rate_counter',
  'audit_log',
];

export interface RestoreReport {
  ok: boolean;
  problems: string[];
  counts: Record<string, number>;
  decrypted?: { keys: number; failed: number };
}

export async function verifyRestore(
  db: SqlReader,
  options: { testAccount?: { email: string; keyEncryptionKey: string } } = {},
): Promise<RestoreReport> {
  const problems: string[] = [];
  const integrity = db.all<{ integrity_check: string }>('PRAGMA integrity_check');
  if (integrity[0]?.integrity_check !== 'ok')
    problems.push(`integrity_check: ${integrity.map((r) => r.integrity_check).join('; ')}`);

  const broken = db.all<{ table: string; parent: string }>('PRAGMA foreign_key_check');
  for (const row of broken.slice(0, 20))
    problems.push(`foreign key: a ${row.table} row points at a missing ${row.parent}`);
  if (broken.length > 20) problems.push(`foreign key: ${broken.length - 20} more`);

  const tables = new Set(
    db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name),
  );
  const counts: Record<string, number> = {};
  for (const table of REQUIRED_TABLES) {
    if (!tables.has(table)) {
      problems.push(`missing table ${table}`);
      continue;
    }
    counts[table] = db.all<{ n: number }>(`SELECT count(*) AS n FROM "${table}"`)[0]?.n ?? 0;
  }

  if (tables.has('user_settings')) {
    const documents = db.all<{ user_id: string; document: string }>(
      'SELECT user_id, document FROM user_settings',
    );
    for (const row of documents) {
      try {
        checkSettings(JSON.parse(row.document));
      } catch (error) {
        problems.push(
          `user_settings for ${row.user_id}: ${error instanceof Error ? error.message : 'invalid'}`,
        );
      }
    }
  }

  let decrypted: RestoreReport['decrypted'];
  if (options.testAccount) {
    const [user] = db.all<{ id: string }>('SELECT id FROM "user" WHERE email = ?', options.testAccount.email);
    const keys = user
      ? db.all<{ ref: string; sealed: string }>(
          'SELECT ref, sealed FROM provider_key WHERE user_id = ?',
          user.id,
        )
      : [];
    if (!user || keys.length === 0)
      problems.push(`test account ${options.testAccount.email}: no account or keys`);
    else {
      try {
        const keyring = await parseKeyring(options.testAccount.keyEncryptionKey);
        decrypted = { keys: 0, failed: 0 };
        for (const key of keys) {
          try {
            await openSecret(keyring, key.sealed, { userId: user.id, ref: key.ref });
            decrypted.keys += 1;
          } catch {
            decrypted.failed += 1;
          }
        }
        if (decrypted.failed > 0)
          problems.push(`test account: ${decrypted.failed} of ${keys.length} keys didn't open`);
      } catch {
        problems.push("test account: the key encryption key didn't parse");
      }
    }
  }

  return { ok: problems.length === 0, problems, counts, ...(decrypted ? { decrypted } : {}) };
}

// The command line, on Bun.
declare const Bun: unknown;
if (typeof Bun !== 'undefined' && (import.meta as { main?: boolean }).main) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const file = option('db');
  if (!file) {
    console.error(
      'usage: verify.ts --db <restored.db> [--email <test account>]  (the key in RESTORE_KEY_ENCRYPTION_KEY)',
    );
    process.exit(2);
  }
  const { Database } = (await import('bun:sqlite' as string)) as {
    Database: new (
      path: string,
      options: { readonly: boolean },
    ) => {
      query(sql: string): { all(...params: unknown[]): unknown[] };
    };
  };
  const sqlite = new Database(file, { readonly: true });
  const reader: SqlReader = {
    all: <T>(sql: string, ...params: unknown[]) => sqlite.query(sql).all(...params) as T[],
  };
  const email = option('email');
  const keyEncryptionKey = process.env.RESTORE_KEY_ENCRYPTION_KEY;
  const report = await verifyRestore(
    reader,
    email && keyEncryptionKey ? { testAccount: { email, keyEncryptionKey } } : {},
  );
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
