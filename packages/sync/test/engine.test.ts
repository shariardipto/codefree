// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  LiveClient,
  type LiveSocket,
  type LocalRecord,
  MemorySyncStore,
  newerThan,
  type PullResponse,
  type PushItem,
  type PushResponse,
  SyncEngine,
  type SyncStatus,
  type SyncTransport,
  TransportError,
  type WireItem,
} from '../src/index.js';
import { ManualTimers, settle } from './fakes.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const wire = (
  n: number,
  updated_at: number,
  rev: number,
  device_id = 'server-dev',
  deleted = false,
): WireItem => ({
  item_id: id(n),
  rev,
  updated_at,
  deleted,
  ciphertext: deleted ? null : `c${n}u${updated_at}`,
  device_id,
});
const local = (n: number, updated_at: number, device_id = 'me'): LocalRecord => ({
  item_id: id(n),
  updated_at,
  deleted: false,
  ciphertext: `c${n}u${updated_at}`,
  device_id,
});

/** A scripted transport: queued pull pages and push answers, or errors. */
class FakeTransport implements SyncTransport {
  pulls: number[] = [];
  pushes: PushItem[][] = [];
  pages: Array<PullResponse | Error> = [];
  answers: Array<((items: PushItem[]) => PushResponse) | Error> = [];

  async pull(since: number): Promise<PullResponse> {
    this.pulls.push(since);
    const next = this.pages.shift() ?? { rev: since, items: [], more: false, reset: false };
    if (next instanceof Error) throw next;
    return next;
  }

  async push(items: PushItem[]): Promise<PushResponse> {
    this.pushes.push(items);
    const next = this.answers.shift() ?? ((sent: PushItem[]) => okAll(sent));
    if (next instanceof Error) throw next;
    return next(items);
  }
}
const okAll = (items: PushItem[], rev = 100): PushResponse => ({
  rev,
  results: items.map((item, k) => ({
    item_id: item.item_id,
    status: 'ok' as const,
    rev: rev - items.length + k + 1,
  })),
});

function setup() {
  const store = new MemorySyncStore();
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const statuses: SyncStatus[] = [];
  const engine = new SyncEngine({
    store,
    transport,
    timers,
    random: () => 0.5,
    onStatus: (s) => statuses.push(s),
  });
  return { store, transport, timers, engine, statuses };
}

describe('conflict rule', () => {
  it('later updated_at wins; a tie goes to the higher device id', () => {
    expect(newerThan({ updated_at: 2, device_id: 'a' }, { updated_at: 1, device_id: 'z' })).toBe(true);
    expect(newerThan({ updated_at: 1, device_id: 'b' }, { updated_at: 1, device_id: 'a' })).toBe(true);
    expect(newerThan({ updated_at: 1, device_id: 'a' }, { updated_at: 1, device_id: 'a' })).toBe(false);
  });
});

describe('SyncEngine', () => {
  it('pulls every page, then pushes the outbox and clears acknowledged items', async () => {
    const { store, transport, engine, statuses } = setup();
    await store.put(local(9, 500), true);
    transport.pages = [
      { rev: 2, items: [wire(1, 100, 1), wire(2, 100, 2)], more: true, reset: false },
      { rev: 3, items: [wire(3, 100, 3)], more: false, reset: false },
    ];
    await engine.sync();
    expect(transport.pulls).toEqual([0, 2]);
    expect(await store.lastRev()).toBe(3);
    expect(transport.pushes).toEqual([
      [{ item_id: id(9), updated_at: 500, deleted: false, ciphertext: 'c9u500' }],
    ]);
    expect(await store.pending(10)).toEqual([]);
    expect(store.snapshot()).toHaveLength(4);
    expect(statuses.at(-1)).toEqual({ state: 'idle' });
  });

  it('keeps a local change that wins over the server copy, and takes the server copy otherwise', async () => {
    const { store, transport, engine } = setup();
    await store.put(local(1, 300), true); // newer than the server's
    await store.put(local(2, 100), true); // older than the server's
    transport.pages = [{ rev: 2, items: [wire(1, 200, 1), wire(2, 200, 2)], more: false, reset: false }];
    transport.answers = [(items) => okAll(items)];
    await engine.sync();
    expect(transport.pushes[0]?.map((i) => i.item_id)).toEqual([id(1)]);
    expect((await store.get(id(2)))?.record.updated_at).toBe(200);
  });

  it('takes the server copy when a push comes back stale', async () => {
    const { store, transport, engine } = setup();
    await store.put(local(1, 100), true);
    transport.answers = [
      () => ({ rev: 7, results: [{ item_id: id(1), status: 'stale', current: wire(1, 900, 7) }] }),
    ];
    await engine.sync();
    expect(await store.get(id(1))).toEqual({
      record: { ...local(1, 900, 'server-dev'), ciphertext: 'c1u900' },
      pending: false,
    });
  });

  it('does not acknowledge a record that changed again while its push was in flight', async () => {
    const { store, transport, engine } = setup();
    await store.put(local(1, 100), true);
    transport.answers = [
      (items) => {
        void store.put(local(1, 200), true); // the user edits while the request is out
        return okAll(items);
      },
      (items) => okAll(items),
    ];
    await engine.sync();
    expect(transport.pushes.map((p) => p[0]?.updated_at)).toEqual([100, 200]);
    expect(await store.pending(10)).toEqual([]);
  });

  it('drops synced state and pulls from 0 when the server says reset', async () => {
    const { store, transport, engine } = setup();
    await store.put(local(1, 100), false);
    await store.setLastRev(40);
    transport.pages = [
      { rev: 50, items: [], more: false, reset: true },
      { rev: 50, items: [wire(5, 10, 50)], more: false, reset: false },
    ];
    await engine.sync();
    expect(transport.pulls).toEqual([40, 0]);
    expect(store.snapshot().map((e) => e.record.item_id)).toEqual([id(5)]);
  });

  it('re-pushes everything when the server is behind (restored from a backup)', async () => {
    const { store, transport, engine } = setup();
    await store.put(local(1, 100), false);
    await store.put(local(2, 100), false);
    await store.setLastRev(90);
    transport.pages = [{ rev: 60, items: [], more: false, reset: false }];
    await engine.sync();
    expect(transport.pushes[0]?.map((i) => i.item_id).sort()).toEqual([id(1), id(2)]);
    expect(await store.lastRev()).toBe(60);
  });

  it('backs off from 2 s with jitter after network errors, then recovers', async () => {
    const { transport, timers, engine, statuses } = setup();
    transport.pages = [
      new TransportError('offline'),
      new TransportError('offline'),
      new TransportError('boom', 503),
    ];
    await engine.sync();
    expect(statuses.at(-1)).toMatchObject({ state: 'paused' });
    expect(timers.nextAt()).toBe(timers.now() + 2_000);
    await timers.advance(2_000);
    expect(timers.nextAt()).toBe(timers.now() + 4_000);
    await timers.advance(4_000);
    expect(timers.nextAt()).toBe(timers.now() + 8_000);
    await timers.advance(8_000);
    expect(transport.pulls).toHaveLength(4);
    expect(statuses.at(-1)).toEqual({ state: 'idle' });
  });

  it('waits exactly as long as a 429 asks, and stops on 401', async () => {
    const { transport, timers, engine, statuses } = setup();
    transport.pages = [new TransportError('quota', 429, 'daily_quota', 3_600)];
    await engine.sync();
    expect(statuses.at(-1)).toMatchObject({ state: 'paused', reason: 'daily_quota' });
    expect(timers.nextAt()).toBe(timers.now() + 3_600_000);

    const second = setup();
    second.transport.pages = [new TransportError('signed out', 401)];
    await second.engine.sync();
    expect(second.statuses.at(-1)).toEqual({ state: 'stopped', reason: 'signed_out' });
    second.engine.localChanged();
    expect(second.timers.nextAt()).toBeUndefined();
  });

  it('pushes local changes without pulling first, once it has pulled (R9: one request per push)', async () => {
    const { store, transport, timers, engine } = setup();
    await engine.sync();
    expect(transport.pulls).toHaveLength(1);
    await store.put(
      { item_id: 'x', updated_at: 1, deleted: false, ciphertext: 'AQID', device_id: 'd' },
      true,
    );
    engine.localChanged();
    await timers.advance(2_000);
    expect(transport.pushes).toHaveLength(1);
    expect(transport.pulls).toHaveLength(1);
    // A sync() or a ping in between still brings the pull back.
    await store.put(
      { item_id: 'y', updated_at: 2, deleted: false, ciphertext: 'AQID', device_id: 'd' },
      true,
    );
    engine.localChanged();
    await engine.sync();
    expect(transport.pulls).toHaveLength(2);
  });

  it('debounces local changes for 2 s, and pulls at once on a newer live revision', async () => {
    const { store, transport, timers, engine } = setup();
    engine.localChanged();
    await timers.advance(1_000);
    engine.localChanged();
    await timers.advance(1_999);
    expect(transport.pulls).toHaveLength(0);
    await timers.advance(1);
    expect(transport.pulls).toHaveLength(1);

    await store.setLastRev(10);
    await engine.live('{"t":"rev","rev":10}');
    await engine.live('not json');
    await engine.live('{"t":"other"}');
    expect(timers.nextAt()).toBeUndefined();
    await engine.live('{"t":"rev","rev":11}');
    await timers.advance(0);
    expect(transport.pulls).toHaveLength(2);
  });

  it('shares one run between concurrent calls, and goes round once more if asked during it', async () => {
    const { transport, engine } = setup();
    const a = engine.sync();
    const b = engine.sync();
    await Promise.all([a, b]);
    expect(transport.pulls).toHaveLength(2);
  });
});

describe('LiveClient', () => {
  class FakeSocket implements LiveSocket {
    listeners = new Map<string, Array<(e: { data?: unknown }) => void>>();
    closed = false;
    addEventListener(type: string, fn: (e: { data?: unknown }) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    emit(type: string, data?: unknown) {
      for (const fn of this.listeners.get(type) ?? []) fn({ data });
    }
    close() {
      this.closed = true;
    }
  }

  it('syncs on every open, passes messages on, and reconnects with backoff', async () => {
    const timers = new ManualTimers();
    const sockets: FakeSocket[] = [];
    const opens: number[] = [];
    const messages: string[] = [];
    const client = new LiveClient({
      connect: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      onOpen: () => opens.push(timers.now()),
      onMessage: (m) => messages.push(m),
      timers,
      random: () => 0.5,
    });
    client.start();
    sockets[0]?.emit('open');
    sockets[0]?.emit('message', '{"t":"rev","rev":3}');
    sockets[0]?.emit('message', new Uint8Array([1]));
    expect(messages).toEqual(['{"t":"rev","rev":3}']);
    sockets[0]?.emit('close');
    sockets[0]?.emit('error'); // a second signal for the same loss is ignored
    expect(timers.nextAt()).toBe(timers.now() + 2_000);
    await timers.advance(2_000);
    expect(sockets).toHaveLength(2);
    sockets[1]?.emit('close');
    expect(timers.nextAt()).toBe(timers.now() + 4_000);
    await timers.advance(4_000);
    sockets[2]?.emit('open');
    expect(opens).toHaveLength(2);
    client.stop();
    expect(sockets[2]?.closed).toBe(true);
    await settle();
    expect(timers.nextAt()).toBeUndefined();
  });
});
