// SPDX-License-Identifier: Apache-2.0
// Metering for workerd tests (doc/09-hosting.md, request budget): Worker requests and D1 rows read and written, from
// D1's result meta. The budget test and the settings tests share it.
import { env } from 'cloudflare:workers';

export interface Meter {
  worker: number;
  rowsRead: number;
  rowsWritten: number;
  routes: string[];
  inFlight: number;
}
export const meter = (): Meter => ({
  worker: 0,
  rowsRead: 0,
  rowsWritten: 0,
  routes: [],
  inFlight: 0,
});

/** The Worker's bindings, metered: D1 rows read and written, from each result's meta. */
export function meteredEnv(m: Meter): typeof env {
  const targets = new WeakMap<object, D1PreparedStatement>();
  const count = <T>(result: T): T => {
    const meta = (result as { meta?: { rows_read?: number; rows_written?: number } })?.meta;
    m.rowsRead += meta?.rows_read ?? 0;
    m.rowsWritten += meta?.rows_written ?? 0;
    return result;
  };
  const statement = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const read = /^\s*(select|with)\b/i.test(sql);
    const proxy = new Proxy(stmt, {
      get(target, prop) {
        if (prop === 'bind') return (...args: unknown[]) => statement(target.bind(...args), sql);
        if (prop === 'all' || prop === 'run') return async () => count(await target[prop]());
        // raw() and first() return no meta. A read runs once more through all() to learn its rows read; a write
        // (INSERT … RETURNING) runs once, through all(), and its rows are handed back in raw()'s shape.
        if (prop === 'raw')
          return async (...args: unknown[]) => {
            if (read) {
              count(await target.all());
              return (target.raw as (...a: unknown[]) => unknown)(...args);
            }
            const result = count(await target.all<Record<string, unknown>>());
            return result.results.map((row) => Object.values(row));
          };
        if (prop === 'first')
          return async (column?: string) => {
            const result = count(await target.all<Record<string, unknown>>());
            const row = result.results[0] ?? null;
            return column ? (row?.[column] ?? null) : row;
          };
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    targets.set(proxy, stmt);
    return proxy;
  };
  const DB = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => statement(target.prepare(sql), sql);
      if (prop === 'batch')
        return async (stmts: D1PreparedStatement[]) => {
          const results = await target.batch(stmts.map((s) => targets.get(s) ?? s));
          for (const r of results) count(r);
          return results;
        };
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...env, DB };
}
