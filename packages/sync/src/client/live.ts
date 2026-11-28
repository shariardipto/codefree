// SPDX-License-Identifier: Apache-2.0
// The live socket for the CLI, desktop app and VS Code (doc/05-accounts-sync.md, live updates). REVIEW REQUIRED.
// One socket per running app. No app-level heartbeats: protocol pings keep it alive and aren't billed. After a drop
// it reconnects with backoff, and every (re)open triggers a sync so nothing pushed meanwhile is missed.
import { BACKOFF_MAX_MS, BACKOFF_MIN_MS, systemTimers, type Timers } from './engine.js';

/** The socket surface used here; the platform WebSocket satisfies it. */
export interface LiveSocket {
  addEventListener(
    type: 'open' | 'close' | 'error' | 'message',
    listener: (event: { data?: unknown }) => void,
  ): void;
  close(code?: number, reason?: string): void;
}

export interface LiveClientOptions {
  /** Opens the authenticated socket (the caller adds its bearer token). */
  connect: () => LiveSocket;
  onMessage: (text: string) => void;
  /** Called on every open, first or after a reconnect. */
  onOpen: () => void;
  timers?: Timers;
  random?: () => number;
}

export class LiveClient {
  private socket: LiveSocket | undefined;
  private timer: unknown;
  private failures = 0;
  private stopped = false;
  private readonly timers: Timers;
  private readonly random: () => number;

  constructor(private readonly options: LiveClientOptions) {
    this.timers = options.timers ?? systemTimers;
    this.random = options.random ?? Math.random;
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
    this.socket?.close(1000, 'client stopped');
    this.socket = undefined;
  }

  private open(): void {
    if (this.stopped) return;
    let socket: LiveSocket;
    try {
      socket = this.options.connect();
    } catch {
      this.retry();
      return;
    }
    this.socket = socket;
    let closed = false;
    const lost = () => {
      if (closed || this.socket !== socket) return;
      closed = true;
      this.socket = undefined;
      this.retry();
    };
    socket.addEventListener('open', () => {
      this.failures = 0;
      this.options.onOpen();
    });
    socket.addEventListener('message', (event) => {
      if (typeof event.data === 'string') this.options.onMessage(event.data);
    });
    socket.addEventListener('close', lost);
    socket.addEventListener('error', lost);
  }

  private retry(): void {
    if (this.stopped) return;
    this.failures += 1;
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (this.failures - 1));
    const wait = Math.round(base * (0.75 + this.random() * 0.5));
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      this.open();
    }, wait);
  }
}
