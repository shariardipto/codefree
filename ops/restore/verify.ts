// SPDX-License-Identifier: Apache-2.0
// The restore drill's check (doc/16-operations.md, backups). REVIEW REQUIRED (ops/backup). Run it on a database
// restored from a backup export:
//   RESTORE_PASSPHRASE=… pnpm --filter @codefree/ops verify-restore --db restored.db --email test-account@…
// It checks SQLite's integrity and foreign keys, that every table is there and the per-user counters match the
// items, and, with a test account's passphrase, that its items decrypt. It prints a report and exits 1 on problems.
import { decryptItem, importVaultKey, unlockWithPassphrase, type VaultRecord } from '@codefree/crypto';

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
  'vault_key',
  'sync_item',
  'sync_counter',
  'rate_counter',
  'audit_log',
];

export interface RestoreReport {
  ok: boolean;
  problems: string[];
  counts: Record<string, number>;
  decrypted?: { items: number; failed: number };
}

const toBytes = (value: unknown): Uint8Array =>
  value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBufferLike);

export async function verifyRestore(
  db: SqlReader,
  options: { testAccount?: { email: string; passphrase: string } } = {},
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

  if (tables.has('sync_item') && tables.has('sync_counter')) {
    const mismatched = db.all<{ user_id: string; counted: number; actual: number; rev: number; top: number }>(
      `SELECT c.user_id, c.items AS counted, c.rev AS rev,
              (SELECT count(*) FROM sync_item i WHERE i.user_id = c.user_id AND i.deleted = 0) AS actual,
              (SELECT coalesce(max(rev), 0) FROM sync_item i WHERE i.user_id = c.user_id) AS top
       FROM sync_counter c`,
    );
    for (const row of mismatched) {
      if (row.counted !== row.actual)
        problems.push(`sync_counter for ${row.user_id}: ${row.counted} items counted, ${row.actual} stored`);
      if (row.top > row.rev)
        problems.push(`sync_counter for ${row.user_id}: an item is past the counter's rev`);
    }
  }

  let decrypted: RestoreReport['decrypted'];
  if (options.testAccount) {
    const [user] = db.all<{ id: string }>('SELECT id FROM "user" WHERE email = ?', options.testAccount.email);
    const [vault] = user
      ? db.all<{ key_version: number; kdf: string; wrap_passphrase: string; wrap_recovery: string }>(
          'SELECT key_version, kdf, wrap_passphrase, wrap_recovery FROM vault_key WHERE user_id = ?',
          user.id,
        )
      : [];
    if (!user || !vault) problems.push(`test account ${options.testAccount.email}: no account or vault`);
    else {
      const record: VaultRecord = {
        key_version: vault.key_version,
        kdf: typeof vault.kdf === 'string' ? JSON.parse(vault.kdf) : vault.kdf,
        wrap_passphrase: vault.wrap_passphrase,
        wrap_recovery: vault.wrap_recovery,
      };
      try {
        const raw = await unlockWithPassphrase(record, user.id, options.testAccount.passphrase);
        const key = await importVaultKey(raw);
        raw.fill(0);
        decrypted = { items: 0, failed: 0 };
        const items = db.all<{ item_id: string; ciphertext: unknown }>(
          'SELECT item_id, ciphertext FROM sync_item WHERE user_id = ? AND deleted = 0',
          user.id,
        );
        for (const item of items) {
          try {
            await decryptItem(
              key,
              { userId: user.id, itemId: item.item_id, keyVersion: record.key_version },
              toBytes(item.ciphertext),
            );
            decrypted.items += 1;
          } catch {
            decrypted.failed += 1;
          }
        }
        if (decrypted.failed > 0) problems.push(`test account: ${decrypted.failed} items didn't decrypt`);
      } catch {
        problems.push("test account: the passphrase didn't unlock its vault");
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
      'usage: verify.ts --db <restored.db> [--email <test account>]  (passphrase in RESTORE_PASSPHRASE)',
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
  const passphrase = process.env.RESTORE_PASSPHRASE;
  const report = await verifyRestore(
    reader,
    email && passphrase ? { testAccount: { email, passphrase } } : {},
  );
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
