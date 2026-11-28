// SPDX-License-Identifier: Apache-2.0
// A SyncStore in memory: for tests, and the reference the SQLite and IndexedDB stores follow.
import type { LocalRecord, SyncStore } from './engine.js';

export class MemorySyncStore implements SyncStore {
  private rev = 0;
  private readonly records = new Map<string, { record: LocalRecord; pending: boolean; order: number }>();
  private order = 0;

  async lastRev(): Promise<number> {
    return this.rev;
  }

  async setLastRev(rev: number): Promise<void> {
    this.rev = rev;
  }

  async get(itemId: string) {
    const entry = this.records.get(itemId);
    return entry ? { record: { ...entry.record }, pending: entry.pending } : undefined;
  }

  async put(record: LocalRecord, pending: boolean): Promise<void> {
    this.records.set(record.item_id, { record: { ...record }, pending, order: this.order++ });
  }

  async pending(limit: number): Promise<LocalRecord[]> {
    return [...this.records.values()]
      .filter((e) => e.pending)
      .sort((a, b) => a.order - b.order)
      .slice(0, limit)
      .map((e) => ({ ...e.record }));
  }

  async clear(): Promise<void> {
    this.records.clear();
  }

  /** Queued records keep their place; the rest join the back of the queue, oldest change first. */
  async markAllPending(): Promise<void> {
    const waiting = [...this.records.values()]
      .filter((e) => !e.pending)
      .sort((a, b) => a.record.updated_at - b.record.updated_at);
    for (const entry of waiting) {
      entry.pending = true;
      entry.order = this.order++;
    }
  }

  /** Test helper: every record, with its pending flag. */
  snapshot(): Array<{ record: LocalRecord; pending: boolean }> {
    return [...this.records.values()].map((e) => ({ record: { ...e.record }, pending: e.pending }));
  }
}
