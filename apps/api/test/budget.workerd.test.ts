// SPDX-License-Identifier: Apache-2.0
// Request budget (doc/09-hosting.md, request budget; R9): one simulated day per active user against this Worker,
// running the real client sync code (SyncEngine, HttpSyncTransport, the bootstrap-primed first pull, the live
// socket's "rev" pull) on manual timers. It meters Worker requests, Durable Object requests and D1 rows read (from
// D1's result meta, hence workerd) and fails if a day passes a target. A new hosted call goes into doc/09's table and
// into this test in the same change.
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { serverSchema } from '@codefree/db';
import {
  HttpSyncTransport,
  type LocalRecord,
  MemorySyncStore,
  primeFirstPull,
  SyncEngine,
  type SyncStatus,
  type Timers,
} from '@codefree/sync';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/entry.worker.js';
import { ORIGIN, seedSession, seedUser } from './api.suite.js';

// doc/09-hosting.md, request budget. D1 rows read: ADR-026. Rows written are planned at 15 a user on average
// (ADR-036; ops/monitor/headroom.ts); a heavy simulated day may write up to 25, and more fails here, so a new write
// is noticed and planned for.
const TARGETS = { worker: 15, durableObject: 5, rowsRead: 100, rowsWrittenHeavyDay: 25 };
const MINUTE = 60_000;

interface Meter {
  worker: number;
  durableObject: number;
  rowsRead: number;
  rowsWritten: number;
  routes: string[];
  inFlight: number;
}
const meter = (): Meter => ({
  worker: 0,
  durableObject: 0,
  rowsRead: 0,
  rowsWritten: 0,
  routes: [],
  inFlight: 0,
});

/** The Worker's bindings, metered: D1 rows read from each result's meta, and every Durable Object call. */
function meteredEnv(m: Meter): typeof env {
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
  const SYNC_HUB = new Proxy(env.SYNC_HUB, {
    get(target, prop) {
      if (prop === 'get')
        return (id: DurableObjectId) => {
          const stub = target.get(id);
          // Only what the Worker calls, as method calls, so the RPC stub keeps its binding.
          const call = stub as unknown as Record<'fetch' | 'notify', (...a: unknown[]) => Promise<unknown>>;
          return {
            fetch: (...args: unknown[]) => {
              m.durableObject++;
              return call.fetch(...args);
            },
            notify: (...args: unknown[]) => {
              m.durableObject++;
              return call.notify(...args);
            },
          };
        };
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...env, DB, SYNC_HUB };
}

/** A device talking to the Worker, every request metered. */
function client(m: Meter, token: string) {
  const bindings = meteredEnv(m);
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    request.headers.set('authorization', `Bearer ${token}`);
    m.worker++;
    m.inFlight++;
    m.routes.push(new URL(request.url).pathname);
    try {
      const ctx = createExecutionContext();
      const res = await worker.fetch(request, bindings, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    } finally {
      m.inFlight--;
    }
  }) as typeof fetch;
  return { fetch: fetchFn };
}

/** Manual time: timers fire only when the day moves on. */
class Day implements Timers {
  private time = Date.parse('2026-11-30T06:00:00Z');
  private nextId = 1;
  private readonly tasks = new Map<number, { at: number; fn: () => void }>();
  now = () => this.time;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.tasks.set(id, { at: this.time + Math.max(0, ms), fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }
  /** Moves the day on, running due timers, and waits for the work they start. */
  async pass(ms: number, m: Meter): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.tasks.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.tasks.delete(due[0]);
      this.time = Math.max(this.time, due[1].at);
      due[1].fn();
      await quiet(m);
    }
    this.time = end;
    await quiet(m);
  }
}

/** Waits until no request is in flight. */
async function quiet(m: Meter): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (m.inFlight === 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (m.inFlight === 0) return;
    }
  }
}

/** A client app: the engine over a memory store, as every client runs it. */
function app(m: Meter, token: string, day: Day, primed?: { since: number; changes: unknown }) {
  const { fetch } = client(m, token);
  const store = new MemorySyncStore();
  const statuses: SyncStatus[] = [];
  const http = new HttpSyncTransport({ baseUrl: ORIGIN, fetch });
  const engine = new SyncEngine({
    store,
    transport: primed ? primeFirstPull(http, { ...primed, at: day.now() }, day.now) : http,
    timers: day,
    onStatus: (s) => statuses.push(s),
  });
  let n = 0;
  /** A local change, pushed after the engine's debounce. */
  const edit = async () => {
    const record: LocalRecord = {
      item_id: crypto.randomUUID(),
      updated_at: day.now() + n++,
      deleted: false,
      ciphertext: 'AQID',
      device_id: token,
    };
    await store.put(record, true);
    engine.localChanged();
  };
  return { engine, store, fetch, edit, statuses };
}

/** The web app's start: one bootstrap, whose page of changes answers the first pull. */
async function webStart(m: Meter, token: string, day: Day) {
  const { fetch } = client(m, token);
  const since = 0;
  const boot = (await (await fetch(`${ORIGIN}/api/v1/bootstrap?since=${since}`)).json()) as {
    changes: unknown;
  };
  const web = app(m, token, day, { since, changes: boot.changes });
  await web.engine.sync();
  return web;
}

/** The CLI's or editor's start: the live socket (the hub's "rev" pings trigger a pull), then one sync. */
async function socketStart(m: Meter, token: string, day: Day) {
  const device = app(m, token, day);
  const res = await device.fetch(`${ORIGIN}/api/v1/sync/live`, { headers: { upgrade: 'websocket' } });
  const ws = res.webSocket;
  if (!ws) throw new Error(`no socket: ${res.status}`);
  ws.accept();
  ws.addEventListener('message', (e) => void device.engine.live(String(e.data)));
  await device.engine.sync();
  return { ...device, ws };
}

function expectWithinBudget(m: Meter, users: number) {
  const perUser = {
    worker: m.worker / users,
    durableObject: m.durableObject / users,
    rowsRead: m.rowsRead / users,
    rowsWritten: m.rowsWritten / users,
  };
  expect(perUser.worker, m.routes.join('\n')).toBeLessThanOrEqual(TARGETS.worker);
  expect(perUser.durableObject).toBeLessThanOrEqual(TARGETS.durableObject);
  expect(perUser.rowsRead, JSON.stringify(perUser)).toBeLessThanOrEqual(TARGETS.rowsRead);
  expect(perUser.rowsWritten, JSON.stringify(perUser)).toBeLessThanOrEqual(TARGETS.rowsWrittenHeavyDay);
  return perUser;
}

let user = 0;
async function account(kinds: Array<'web' | 'cli'>) {
  const db = drizzle(env.DB, { schema: serverSchema });
  const id = `budget-${++user}`;
  await seedUser(db, id, `${id}@example.com`);
  const tokens: string[] = [];
  for (const [i, kind] of kinds.entries()) {
    const token = `tok-${id}-${kind}-${i}`;
    await seedSession(db, id, kind, token);
    tokens.push(token);
  }
  return tokens;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('request budget: one simulated day per active user (≤15 Worker requests, ≤5 DO requests, ≤100 D1 rows)', () => {
  it('web only: two visits, focus pulls, and edits', async () => {
    const [web] = await account(['web']);
    const m = meter();
    const day = new Day();
    for (const visit of [0, 1]) {
      const tab = await webStart(m, web as string, day);
      // Focus pulls, at most one every 5 minutes (apps/web/src/lib/sync.ts).
      for (const _ of [0, 1, 2]) {
        await day.pass(20 * MINUTE, m);
        await tab.engine.sync();
      }
      await tab.edit();
      await tab.edit(); // two quick edits: one push after the debounce
      await day.pass(MINUTE, m);
      await tab.edit();
      await day.pass(MINUTE, m);
      expect(await tab.store.pending(10), `visit ${visit}`).toEqual([]);
      tab.engine.stop();
      await day.pass(4 * 60 * MINUTE, m);
    }
    expectWithinBudget(m, 1);
  });

  it('CLI plus web: the CLI keeps its socket; web edits reach it as pings', async () => {
    const [web, cli] = await account(['web', 'cli']);
    const m = meter();
    const day = new Day();
    const gateway = await socketStart(m, cli as string, day);
    const tab = await webStart(m, web as string, day);
    for (const _ of [0, 1, 2]) {
      await day.pass(20 * MINUTE, m);
      await tab.engine.sync();
    }
    await tab.edit();
    await day.pass(MINUTE, m);
    await tab.edit();
    await day.pass(MINUTE, m);
    await expect.poll(async () => (await gateway.store.lastRev()) > 0).toBe(true);
    await day.pass(MINUTE, m);
    gateway.ws.close();
    expectWithinBudget(m, 1);
  });

  // Phase 3: the desktop app is the web UI on the CLI's session (`codefree bridge`), so it makes the web's calls with
  // the CLI's token; its tray, the gateway and the Playground's pairing are on this computer only.
  it('CLI plus desktop: the gateway keeps its socket; the desktop app visits like the web, on the same session', async () => {
    const [cli] = await account(['cli']);
    const m = meter();
    const day = new Day();
    const gateway = await socketStart(m, cli as string, day);
    const desktop = await webStart(m, cli as string, day);
    for (const _ of [0, 1, 2]) {
      await day.pass(20 * MINUTE, m);
      await desktop.engine.sync();
    }
    // One device: the hub doesn't ping the gateway about the app's pushes. `codefree bridge` pulls after each push.
    for (const _ of [0, 1]) {
      await desktop.edit();
      await day.pass(MINUTE, m);
      await gateway.engine.sync();
    }
    expect(await gateway.store.lastRev()).toBeGreaterThan(0);
    await day.pass(MINUTE, m);
    desktop.engine.stop();
    gateway.ws.close();
    expectWithinBudget(m, 1);
  });

  it('CLI plus VS Code: two socket clients; one edits, the other follows', async () => {
    const [cli, editor] = await account(['cli', 'cli']);
    const m = meter();
    const day = new Day();
    const a = await socketStart(m, cli as string, day);
    const b = await socketStart(m, editor as string, day);
    await a.edit();
    await day.pass(MINUTE, m);
    await a.edit();
    await day.pass(MINUTE, m);
    await expect.poll(async () => (await b.store.lastRev()) > 0).toBe(true);
    await day.pass(MINUTE, m);
    a.ws.close();
    b.ws.close();
    expectWithinBudget(m, 1);
  });

  it('no polling: an idle client makes no hosted calls for an hour', async () => {
    const [cli] = await account(['cli']);
    const m = meter();
    const day = new Day();
    const device = app(m, cli as string, day);
    await device.engine.sync();
    const after = m.worker;
    await day.pass(60 * MINUTE, m);
    expect(m.worker - after).toBe(0);
  });

  it('errors: clients back off and honor Retry-After', async () => {
    const day = new Day();
    // A server that fails every call: backoff from 2 s up to 10 min keeps an hour's attempts small.
    let attempts = 0;
    const down = (async () => {
      attempts++;
      return new Response('{"error":{"code":"internal","message":"down"}}', { status: 503 });
    }) as typeof fetch;
    const failing = new SyncEngine({
      store: new MemorySyncStore(),
      transport: new HttpSyncTransport({ baseUrl: ORIGIN, fetch: down }),
      timers: day,
      random: () => 0.5,
    });
    await failing.sync();
    await day.pass(60 * MINUTE, meter());
    expect(attempts).toBeGreaterThan(3);
    expect(attempts).toBeLessThanOrEqual(15);
    failing.stop();

    // The daily limit: nothing until the time the server named.
    let calls = 0;
    const quota = (async () => {
      calls++;
      return new Response('{"error":{"code":"daily_quota","message":"limit"}}', {
        status: 429,
        headers: { 'retry-after': '7200' },
      });
    }) as typeof fetch;
    const paused = new SyncEngine({
      store: new MemorySyncStore(),
      transport: new HttpSyncTransport({ baseUrl: ORIGIN, fetch: quota }),
      timers: day,
    });
    await paused.sync();
    expect(calls).toBe(1);
    await day.pass(119 * MINUTE, meter());
    expect(calls).toBe(1);
    await day.pass(2 * MINUTE, meter());
    expect(calls).toBe(2);
    paused.stop();
  });
});
