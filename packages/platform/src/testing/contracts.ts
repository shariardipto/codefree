// SPDX-License-Identifier: Apache-2.0
// Contract suites every implementation must pass (in-memory now; Durable Object and Node ones later).
import { describe, expect, it } from 'vitest';
import { type LiveSocket, type RateLimiter, revMessage, SocketRegistry } from '../index.js';

interface ClockControl {
  advance(ms: number): void;
}

export function rateLimiterContract(name: string, make: () => { limiter: RateLimiter; clock: ClockControl }) {
  describe(`RateLimiter contract: ${name}`, () => {
    it('allows up to the limit, then denies with a retry hint', async () => {
      const { limiter } = make();
      const results = [];
      for (let i = 0; i < 4; i++) results.push(await limiter.hit('u1', 3, 60));
      expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
      expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
      expect(results[3]?.retryAfterSeconds).toBeGreaterThan(0);
      expect(results[3]?.retryAfterSeconds).toBeLessThanOrEqual(60);
    });

    it('keeps keys independent', async () => {
      const { limiter } = make();
      await limiter.hit('a', 1, 60);
      expect((await limiter.hit('a', 1, 60)).allowed).toBe(false);
      expect((await limiter.hit('b', 1, 60)).allowed).toBe(true);
    });

    it('resets when the window passes', async () => {
      const { limiter, clock } = make();
      await limiter.hit('k', 1, 60);
      expect((await limiter.hit('k', 1, 60)).allowed).toBe(false);
      clock.advance(60_000);
      expect((await limiter.hit('k', 1, 60)).allowed).toBe(true);
    });
  });
}

class RecordingSocket implements LiveSocket {
  readonly messages: string[] = [];
  constructor(private readonly broken = false) {}
  send(message: string): void {
    if (this.broken) throw new Error('socket closed');
    this.messages.push(message);
  }
}

export function socketRegistryContract() {
  describe('SocketRegistry', () => {
    it('pings every device except the writer', () => {
      const reg = new SocketRegistry();
      const a = new RecordingSocket();
      const b1 = new RecordingSocket();
      const b2 = new RecordingSocket();
      reg.add('dev-a', a);
      reg.add('dev-b', b1);
      reg.add('dev-b', b2);
      expect(reg.broadcast(7, 'dev-a')).toBe(2);
      expect(a.messages).toEqual([]);
      expect(b1.messages).toEqual([revMessage(7)]);
      expect(JSON.parse(b2.messages[0] ?? '')).toEqual({ t: 'rev', rev: 7 });
    });

    it('survives a broken socket and forgets removed ones', () => {
      const reg = new SocketRegistry();
      const ok = new RecordingSocket();
      reg.add('dev-x', new RecordingSocket(true));
      const remove = reg.add('dev-y', ok);
      expect(reg.broadcast(1)).toBe(1);
      remove();
      expect(reg.size).toBe(1);
      expect(reg.broadcast(2)).toBe(0);
    });
  });
}
