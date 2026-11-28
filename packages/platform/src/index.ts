// SPDX-License-Identifier: Apache-2.0
// @codefree/platform: runtime adapter interfaces (doc/12-repo.md, platform interfaces).
// This entry stays runtime-neutral. Implementations: ./cloudflare, ./node, ./testing (in-memory).

/** Wall clock in epoch milliseconds. Injected so tests can control time. */
export interface Clock {
  now(): number;
}

/** Cryptographically secure randomness. */
export interface Random {
  bytes(length: number): Uint8Array;
  uuid(): string;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Hits left in the current window after this one (0 when denied). */
  remaining: number;
  /** Seconds until the window resets; 0 when allowed. */
  retryAfterSeconds: number;
}

/** Fixed-window counter keyed by an opaque string (user id, IP hash, ...). */
export interface RateLimiter {
  hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/** A connected device socket. `send` must never throw on a closed socket. */
export interface LiveSocket {
  send(message: string): void;
}

/** Live "something changed" channel (doc/05-accounts-sync.md, live). */
export interface LiveHub {
  /** Accept a WebSocket upgrade for a signed-in device. */
  accept(request: Request, userId: string, deviceId: string): Promise<Response>;
  /** Tell the user's other devices that their revision moved to `rev`. */
  notify(userId: string, rev: number, exceptDeviceId?: string): Promise<void>;
}

export interface ScheduledJob {
  name: string;
  /** Cron expression; must match a trigger in deploy/wrangler.jsonc. */
  cron: string;
  run(): Promise<void>;
}

export interface Scheduler {
  register(job: ScheduledJob): void;
}

/** Drizzle handle for the server schema plus the dialect it runs on (R7: SQLite only). */
export interface Database<TOrm = unknown> {
  readonly kind: 'd1' | 'sqlite';
  readonly orm: TOrm;
}

/** Everything the control plane needs from its runtime. Built once per request (Worker) or process (Node). */
export interface Platform<TOrm = unknown> {
  clock: Clock;
  random: Random;
  db: Database<TOrm>;
  rateLimiter: RateLimiter;
  liveHub: LiveHub;
}

/** Wire format of a live ping (doc/05-accounts-sync.md). */
export function revMessage(rev: number): string {
  return JSON.stringify({ t: 'rev', rev });
}

/**
 * Per-user registry of device sockets. Pure, so both the SyncHub Durable Object and the Node hub use it.
 */
export class SocketRegistry {
  private readonly byDevice = new Map<string, Set<LiveSocket>>();

  add(deviceId: string, socket: LiveSocket): () => void {
    let set = this.byDevice.get(deviceId);
    if (!set) {
      set = new Set();
      this.byDevice.set(deviceId, set);
    }
    set.add(socket);
    return () => this.remove(deviceId, socket);
  }

  remove(deviceId: string, socket: LiveSocket): void {
    const set = this.byDevice.get(deviceId);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) this.byDevice.delete(deviceId);
  }

  /** Send `rev` to every socket except those of `exceptDeviceId`. Returns how many sockets were sent to. */
  broadcast(rev: number, exceptDeviceId?: string): number {
    const message = revMessage(rev);
    let sent = 0;
    for (const [deviceId, sockets] of this.byDevice) {
      if (deviceId === exceptDeviceId) continue;
      for (const socket of sockets) {
        try {
          socket.send(message);
          sent++;
        } catch {
          // A dead socket is cleaned up by its close handler; never fail the broadcast.
        }
      }
    }
    return sent;
  }

  get size(): number {
    let n = 0;
    for (const set of this.byDevice.values()) n += set.size;
    return n;
  }
}

/** WebCrypto-backed Random; works in every runtime Codefree targets. */
export const webRandom: Random = {
  bytes(length) {
    const out = new Uint8Array(length);
    crypto.getRandomValues(out);
    return out;
  },
  uuid() {
    return crypto.randomUUID();
  },
};

export const systemClock: Clock = { now: () => Date.now() };

/** Fixed-window limiter in memory: exact within one process (Node), per isolate on Workers. */
export { MemoryRateLimiter } from './testing/index.js';
