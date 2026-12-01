// SPDX-License-Identifier: Apache-2.0
// Request budget (doc/09-hosting.md, request budget; ADR-044; R9): one simulated day per active user against this
// Worker, for each client mix, making the calls the clients make (doc/09's table):
//  - the dashboard reads when it starts and on focus, at most every 10 minutes, and before a change;
//  - the CLI reads before a command, at most every 10 minutes, and uploads usage once a day;
//  - the gateway reads when a model is missing or a key is refused (at most every 5 minutes), and every 6 hours while
//    in use;
//  - VS Code and the desktop app go through the CLI (the desktop's pages through `codefree bridge`, which reads after
//    a change).
// It meters Worker requests and D1 rows read and written (from D1's result meta, hence workerd) and fails if a day
// passes a target. A new hosted call goes into doc/09's table and into this test in the same change.
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { serverSchema as s } from '@codefree/db';
import { type Connection, emptySettings, type Settings } from '@codefree/sync';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/entry.worker.js';
import { ORIGIN, seedSession, seedUser } from './api.suite.js';
import { type Meter, meter, meteredEnv } from './meter.js';

// ADR-044's budget, per active user per day on average: the days below must average within it. One busy day (two
// devices and a change, or connecting a provider) may pass the read and write averages, up to the busy-day ceilings;
// more fails either way, so a new call, read or write is noticed and planned for. Worker requests have no busy-day
// allowance: they bind first (doc/09, headroom).
const BUDGET = { worker: 7, rowsRead: 60, rowsWritten: 5 };
const BUSY_DAY = { worker: 7, rowsRead: 80, rowsWritten: 10 };
const DAY = 24 * 60 * 60 * 1000;
const GROQ: Connection = { id: 'c-groq', provider: 'groq', label: 'Groq', enabled: true };

/** One device's session against the Worker, every call metered. It remembers the settings version it last read. */
function device(m: Meter, token: string) {
  const bindings = meteredEnv(m);
  let version = '0';
  let settings: Settings = emptySettings();
  const call = async (path: string, init: RequestInit = {}) => {
    const request = new Request(`${ORIGIN}${path}`, init);
    request.headers.set('authorization', `Bearer ${token}`);
    if (init.body !== undefined) request.headers.set('content-type', 'application/json');
    m.worker++;
    m.routes.push(`${request.method} ${new URL(request.url).pathname}`);
    const ctx = createExecutionContext();
    const res = await worker.fetch(request, bindings, ctx);
    await waitOnExecutionContext(ctx);
    if (!res.ok && res.status !== 304)
      throw new Error(`${request.method} ${path}: ${res.status} ${await res.text()}`);
    return res;
  };
  const read = async (path: string, headers: Record<string, string> = {}) => {
    const res = await call(path, { headers });
    if (res.status === 304) return 'unchanged';
    const body = (await res.json()) as { settings: Settings; version: string };
    settings = body.settings;
    version = body.version;
    return 'read';
  };
  return {
    /** The app start: the account and the devices added lately. */
    start: () => call('/api/v1/bootstrap'),
    /** The website's read: the document and the keys' hints. */
    readSettings: () => read('/api/v1/settings'),
    /** The CLI's and the gateway's read, with the keys; 304 when nothing changed. */
    pull: () => read('/api/v1/settings?keys=1', { 'if-none-match': `"${version}-k"` }),
    /** A change to the document, at the version read. */
    change: async (next: (current: Settings) => Settings) => {
      settings = next(settings);
      const res = await call('/api/v1/settings', {
        method: 'PUT',
        headers: { 'if-match': `"${version}"` },
        body: JSON.stringify({ settings }),
      });
      version = ((await res.json()) as { version: string }).version;
    },
    addKey: async (ref: string) => {
      const res = await call(`/api/v1/keys/${ref}`, {
        method: 'PUT',
        body: JSON.stringify({ key: 'gsk_budget_0123456789abcdefghij' }),
      });
      version = ((await res.json()) as { version: string }).version;
    },
    readUsage: () => call('/api/v1/usage?days=30'),
    uploadUsage: () =>
      call('/api/v1/usage', {
        method: 'POST',
        body: JSON.stringify({
          days: [
            {
              day: new Date().toISOString().slice(0, 10),
              usage: [
                { provider: 'groq', model: 'llama', input_tokens: 9000, output_tokens: 900, requests: 40 },
              ],
            },
          ],
        }),
      }),
  };
}

const pick = (model: string) => (current: Settings) => ({
  ...current,
  connections: current.connections.map((c) => (c.id === GROQ.id ? { ...c, model } : c)),
});

let user = 0;
/** An account whose sessions were last seen yesterday, and (unless new) already has a provider connected. */
async function account(kinds: Array<'web' | 'cli'>, options: { connected?: boolean } = {}) {
  const db = drizzle(env.DB, { schema: s });
  const id = `budget-${++user}`;
  await seedUser(db, id, `${id}@example.com`);
  const tokens: string[] = [];
  for (const [i, kind] of kinds.entries()) {
    const token = `tok-${id}-${kind}-${i}`;
    await seedSession(db, id, kind, token);
    tokens.push(token);
  }
  if (options.connected !== false) {
    const setup = device(meter(), tokens[0] as string);
    await setup.change((c) => ({ ...c, connections: [{ ...GROQ, model: 'llama-3.3-70b' }] }));
    await setup.addKey(GROQ.id);
  }
  // A new day: each session's first call writes its last-seen time (at most once a day).
  await db
    .update(s.device)
    .set({ lastSeenAt: Date.now() - DAY - 60_000 })
    .where(eq(s.device.userId, id));
  return tokens;
}

type Day = { worker: number; rowsRead: number; rowsWritten: number };
const days: Day[] = [];

function expectWithinBudget(m: Meter) {
  const day = { worker: m.worker, rowsRead: m.rowsRead, rowsWritten: m.rowsWritten };
  days.push(day);
  expect(day.worker, m.routes.join('\n')).toBeLessThanOrEqual(BUSY_DAY.worker);
  expect(day.rowsRead, JSON.stringify(day)).toBeLessThanOrEqual(BUSY_DAY.rowsRead);
  expect(day.rowsWritten, JSON.stringify(day)).toBeLessThanOrEqual(BUSY_DAY.rowsWritten);
  return day;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('request budget: one simulated day per active user (ADR-044: on average ≤7 Worker requests, ≤60 D1 rows read, ≤5 written)', () => {
  it('the setup day on the website: sign in, connect a provider with its key, pick a model', async () => {
    const [web] = await account(['web'], { connected: false });
    const m = meter();
    const tab = device(m, web as string);
    await tab.start();
    await tab.readSettings();
    await tab.addKey(GROQ.id); // keys first, then the document that names the connection
    await tab.change((c) => ({ ...c, connections: [GROQ] }));
    await tab.change(pick('llama-3.3-70b'));
    expectWithinBudget(m);
  });

  it('web only: a visit, the usage page, a change, and a return later on', async () => {
    const [web] = await account(['web']);
    const m = meter();
    const tab = device(m, web as string);
    await tab.start();
    await tab.readSettings();
    await tab.readUsage();
    await tab.change(pick('qwen-coder'));
    await tab.readSettings(); // focus, more than 10 minutes later
    expectWithinBudget(m);
  });

  it('CLI with the gateway in use all day', async () => {
    const [cli] = await account(['cli']);
    const m = meter();
    const terminal = device(m, cli as string);
    expect(await terminal.pull()).toBe('read'); // the first command
    await terminal.uploadUsage(); // yesterday's usage, once a day
    expect(await terminal.pull()).toBe('unchanged'); // a later command
    expect(await terminal.pull()).toBe('unchanged'); // the gateway, 6 hours in
    expectWithinBudget(m);
  });

  it('CLI plus web: a change on the website reaches the CLI at its next command', async () => {
    const [web, cli] = await account(['web', 'cli']);
    const m = meter();
    const terminal = device(m, cli as string);
    const tab = device(m, web as string);
    expect(await terminal.pull()).toBe('read');
    await terminal.uploadUsage();
    await tab.start();
    await tab.readSettings();
    await tab.change(pick('qwen-coder'));
    expect(await terminal.pull()).toBe('read');
    expectWithinBudget(m);
  });

  it('CLI plus desktop: the app is the web UI on the CLI session, and the bridge reads after its change', async () => {
    const [cli] = await account(['cli']);
    const m = meter();
    const terminal = device(m, cli as string);
    const app = device(m, cli as string);
    await app.start();
    await app.readSettings();
    await app.change(pick('qwen-coder'));
    expect(await terminal.pull()).toBe('read'); // `codefree bridge` reads after the change
    await terminal.uploadUsage();
    expect(await terminal.pull()).toBe('unchanged'); // the gateway, 6 hours in
    expectWithinBudget(m);
  });

  it('CLI plus VS Code: the editor picks a model through the CLI', async () => {
    const [cli] = await account(['cli']);
    const m = meter();
    const terminal = device(m, cli as string);
    expect(await terminal.pull()).toBe('read');
    await terminal.uploadUsage();
    await terminal.change(pick('qwen-coder')); // `codefree models use`, from the editor
    expect(await terminal.pull()).toBe('unchanged'); // the gateway, 6 hours in
    expectWithinBudget(m);
  });

  it('the days above average within the budget', () => {
    expect(days).toHaveLength(6);
    const average = (key: keyof Day) => days.reduce((n, d) => n + d[key], 0) / days.length;
    const measured = {
      worker: average('worker'),
      rowsRead: average('rowsRead'),
      rowsWritten: average('rowsWritten'),
    };
    for (const key of Object.keys(BUDGET) as Array<keyof Day>)
      expect(measured[key], JSON.stringify({ measured, days })).toBeLessThanOrEqual(BUDGET[key]);
  });
});
