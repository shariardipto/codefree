// SPDX-License-Identifier: Apache-2.0
// Deterministic time for engine tests: timers fire only when the test advances the clock.
import type { Timers } from '../src/index.js';

export class ManualTimers implements Timers {
  private time: number;
  private nextId = 1;
  private readonly tasks = new Map<number, { at: number; fn: () => void }>();

  constructor(start = Date.parse('2026-11-29T10:00:00Z')) {
    this.time = start;
  }

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.tasks.set(id, { at: this.time + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }

  /** When the next timer is due, or undefined when none is set. */
  nextAt(): number | undefined {
    const times = [...this.tasks.values()].map((t) => t.at);
    return times.length ? Math.min(...times) : undefined;
  }

  /** Moves time forward, running due timers in order and letting their promises settle. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.tasks.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.tasks.delete(due[0]);
      this.time = Math.max(this.time, due[1].at);
      due[1].fn();
      await settle();
    }
    this.time = end;
    await settle();
  }
}

/** Lets pending promise chains run. */
export async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}
