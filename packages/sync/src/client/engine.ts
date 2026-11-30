// SPDX-License-Identifier: Apache-2.0
// The client sync engine (doc/05-accounts-sync.md, sync). REVIEW REQUIRED.
// It moves encrypted records between a local SyncStore and the API, and owns the merge rule, so every store
// (SQLite, IndexedDB, memory) behaves the same. Encryption happens above it: records hold ciphertext only.
//
//   sync()          pull every new page, then push the outbox; concurrent calls share one run
//   localChanged()  push after a 2 s debounce, without pulling first (R9: one request per push; the server's
//                   newest-wins rule settles conflicts and answers `stale` with its copy)
//   live(message)   another device pushed: pull now
// Failures pause sync: Retry-After when the server gives one, otherwise backoff from 2 s to 10 min with jitter.
import { newerThan } from '../conflict.js';
import { LiveMessage, type PullResponse, type PushItem, type PushResponse, type WireItem } from '../wire.js';

/** One synced item as the client keeps it: what the server stores, minus the server's rev. */
export interface LocalRecord {
  item_id: string;
  updated_at: number;
  deleted: boolean;
  /** base64url ciphertext; null for a deletion. */
  ciphertext: string | null;
  device_id: string;
}

export interface SyncStore {
  lastRev(): Promise<number>;
  setLastRev(rev: number): Promise<void>;
  get(itemId: string): Promise<{ record: LocalRecord; pending: boolean } | undefined>;
  /** Writes a record. `pending` keeps it in the outbox (a local change not yet acknowledged). */
  put(record: LocalRecord, pending: boolean): Promise<void>;
  /** Outbox records, oldest change first. */
  pending(limit: number): Promise<LocalRecord[]>;
  /** Forgets every synced record (the server reset the account's items). */
  clear(): Promise<void>;
  /** Puts every record back in the outbox (the server lost data and restored an older state). */
  markAllPending(): Promise<void>;
}

export interface SyncTransport {
  pull(since: number): Promise<PullResponse>;
  push(items: PushItem[]): Promise<PushResponse>;
}

/** A failed API call, as the transport reports it. `status` is undefined for network errors. */
export class TransportError extends Error {
  override readonly name = 'TransportError';
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export type SyncStatus =
  | { state: 'idle' }
  | { state: 'syncing' }
  | { state: 'paused'; until: number; reason: string }
  | { state: 'stopped'; reason: string };

export interface Timers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export const PUSH_DEBOUNCE_MS = 2_000;
export const BACKOFF_MIN_MS = 2_000;
export const BACKOFF_MAX_MS = 10 * 60_000;
const PUSH_BATCH = 50;
/** Safety stops: a misbehaving server can't keep a client looping. */
const MAX_PULL_PAGES = 1_000;
const MAX_PUSH_ROUNDS = 50;

export const fromWire = (item: WireItem): LocalRecord => ({
  item_id: item.item_id,
  updated_at: item.updated_at,
  deleted: item.deleted,
  ciphertext: item.ciphertext,
  device_id: item.device_id,
});

export interface SyncEngineOptions {
  store: SyncStore;
  transport: SyncTransport;
  timers?: Timers;
  random?: () => number;
  onStatus?: (status: SyncStatus) => void;
}

export class SyncEngine {
  private readonly store: SyncStore;
  private readonly transport: SyncTransport;
  private readonly timers: Timers;
  private readonly random: () => number;
  private readonly onStatus: (status: SyncStatus) => void;
  private running: Promise<void> | undefined;
  private again = false;
  /** A pull is owed: set by sync() and live pings, cleared once a pull completes. Pushes alone don't need one. */
  private wantPull = true;
  private failures = 0;
  private timer: unknown;
  private pausedUntil = 0;
  private stopped = false;

  constructor(options: SyncEngineOptions) {
    this.store = options.store;
    this.transport = options.transport;
    this.timers = options.timers ?? systemTimers;
    this.random = options.random ?? Math.random;
    this.onStatus = options.onStatus ?? (() => {});
  }

  /** Pull, then push. A call during a run makes the run go round once more. Never rejects. */
  sync(): Promise<void> {
    this.wantPull = true;
    return this.run();
  }

  /** One run: a pull if one is owed, then the outbox. */
  private run(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** A local change went into the store's outbox. */
  localChanged(): void {
    this.schedule(PUSH_DEBOUNCE_MS);
  }

  /** A live-socket message. A newer revision than ours means another device pushed. */
  async live(message: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    const result = LiveMessage.safeParse(parsed);
    if (result.success && result.data.rev > (await this.store.lastRev())) {
      this.wantPull = true;
      this.schedule(0);
    }
  }

  /** Stops timers and future runs (sign-out, or a session the server no longer accepts). */
  stop(reason = 'stopped'): void {
    this.stopped = true;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
    this.onStatus({ state: 'stopped', reason });
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    const at = Math.max(this.timers.now() + delayMs, this.pausedUntil);
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, at - this.timers.now());
  }

  private async loop(): Promise<void> {
    do {
      this.again = false;
      if (this.timers.now() < this.pausedUntil) return this.schedule(0);
      this.onStatus({ state: 'syncing' });
      try {
        if (this.wantPull) {
          // Cleared first, so a sync() or ping during this pull asks for another; restored if the pull fails.
          this.wantPull = false;
          try {
            await this.pullAll();
          } catch (error) {
            this.wantPull = true;
            throw error;
          }
        }
        await this.pushAll();
        this.failures = 0;
        this.pausedUntil = 0;
        this.onStatus({ state: 'idle' });
      } catch (error) {
        this.fail(error);
        return;
      }
    } while (this.again && !this.stopped);
  }

  private fail(error: unknown): void {
    const e = error instanceof TransportError ? error : new TransportError(String(error));
    if (e.status === 401 || e.status === 403) {
      this.stop(e.status === 401 ? 'signed_out' : 'forbidden');
      return;
    }
    let wait: number;
    if (e.retryAfterSeconds !== undefined && e.status === 429) {
      wait = e.retryAfterSeconds * 1000; // daily_quota points at 00:00 UTC
    } else if (e.status !== undefined && e.status >= 400 && e.status < 500) {
      this.stop(e.code ?? `http_${e.status}`); // a request the server will keep refusing
      return;
    } else {
      this.failures += 1;
      const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (this.failures - 1));
      wait = Math.round(base * (0.75 + this.random() * 0.5));
    }
    this.pausedUntil = this.timers.now() + wait;
    this.onStatus({ state: 'paused', until: this.pausedUntil, reason: e.code ?? e.message });
    this.schedule(wait);
  }

  /** Applies a server copy, unless a local change that wins is still waiting to be pushed. */
  private async applyRemote(item: WireItem): Promise<void> {
    const local = await this.store.get(item.item_id);
    if (local?.pending && newerThan(local.record, item)) return;
    await this.store.put(fromWire(item), false);
  }

  private async pullAll(): Promise<void> {
    let since = await this.store.lastRev();
    let resets = 0;
    for (let page = 0; page < MAX_PULL_PAGES; page++) {
      const res = await this.transport.pull(since);
      if (res.reset) {
        if (++resets > 1) throw new TransportError('The server keeps asking for a resync.');
        await this.store.clear();
        await this.store.setLastRev(0);
        since = 0;
        continue;
      }
      if (res.rev < since) {
        // The server is behind what we saw: it was restored from a backup. Re-push everything we have.
        await this.store.markAllPending();
        await this.store.setLastRev(res.rev);
        return;
      }
      for (const item of res.items) await this.applyRemote(item);
      since = res.rev;
      await this.store.setLastRev(since);
      if (!res.more) return;
    }
  }

  private async pushAll(): Promise<void> {
    for (let round = 0; round < MAX_PUSH_ROUNDS; round++) {
      const batch = await this.store.pending(PUSH_BATCH);
      if (batch.length === 0) return;
      const res = await this.transport.push(
        batch.map((r) => ({
          item_id: r.item_id,
          updated_at: r.updated_at,
          deleted: r.deleted,
          ciphertext: r.ciphertext,
        })),
      );
      const sent = new Map(batch.map((r) => [r.item_id, r]));
      for (const result of res.results) {
        if (result.status === 'stale' && result.current) {
          await this.store.put(fromWire(result.current), false); // the server's copy wins
          continue;
        }
        // Acknowledge only if the record wasn't changed again while the push was in flight.
        const now = await this.store.get(result.item_id);
        const pushed = sent.get(result.item_id);
        if (now && pushed && now.record.updated_at === pushed.updated_at)
          await this.store.put(now.record, false);
      }
    }
  }
}
