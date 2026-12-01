// SPDX-License-Identifier: Apache-2.0
// The account's settings document and keys (ADR-041, ADR-042; doc/08-data-api.md, settings). The website reads the
// document and the keys' hints, never a key's value: it sends a key once, when the user pastes it. A change writes
// the document with the version it read; if another device wrote in between, it reads again and re-applies.
import {
  type Settings,
  type SettingsChange,
  SettingsError,
  type SettingsStore,
  updateSettings,
} from '@codefree/sync';
import { ApiError, api } from './api.js';

export interface SettingsView {
  settings: Settings;
  version: string;
  /** Each stored key's reference and last four characters. */
  keys: Array<{ ref: string; hint: string }>;
  /** The free models each connection's provider listed with its key, on the server (ADR-047). */
  lists?: Record<string, { models: string[]; error?: string; listed_at: number }>;
}

export const fetchSettings = () => api<SettingsView>('/api/v1/settings');

/** Asks the server to list one connection's models again, or every list over a day old (ADR-047). */
export const refreshLists = (connection?: string) =>
  api<{ refreshed: string[] }>('/api/v1/models/refresh', {
    method: 'POST',
    body: connection ? { connection } : {},
  });

export interface KeyChanges {
  set?: ReadonlyArray<{ ref: string; value: string }>;
  remove?: readonly string[];
}

/** Saves keys first (a connection never shows without its key), then the document's changes. */
export async function saveChanges(
  current: SettingsView,
  changes: readonly SettingsChange[],
  keys: KeyChanges = {},
): Promise<void> {
  let version = current.version;
  // A key write bumps the version: if ours was current, the document we hold still matches it.
  const adopt = (next: string) => {
    if (Number(next) === Number(version) + 1) version = next;
  };
  for (const { ref, value } of keys.set ?? []) {
    const res = await api<{ version: string }>(`/api/v1/keys/${encodeURIComponent(ref)}`, {
      method: 'PUT',
      body: { key: value },
    });
    adopt(res.version);
  }
  for (const ref of keys.remove ?? []) {
    try {
      const res = await api<{ version: string }>(`/api/v1/keys/${encodeURIComponent(ref)}`, {
        method: 'DELETE',
      });
      adopt(res.version);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }
  if (changes.length === 0) return;
  let first = true;
  const store: SettingsStore = {
    read: async () => {
      if (first) {
        first = false;
        return { settings: current.settings, version };
      }
      const fresh = await fetchSettings();
      return { settings: fresh.settings, version: fresh.version };
    },
    write: async (settings, base) => {
      try {
        const res = await api<{ version: string }>('/api/v1/settings', {
          method: 'PUT',
          body: { settings },
          headers: { 'if-match': `"${base}"` },
        });
        return { ok: true, version: res.version };
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) return { ok: false };
        throw error;
      }
    },
  };
  await updateSettings(store, changes);
}

/** A change's error in words to show (a SettingsError already is). */
export const problemText = (error: unknown) =>
  error instanceof SettingsError || error instanceof Error ? error.message : String(error);

export interface UsageView {
  from: string;
  to: string;
  days: Array<{
    day: string;
    input_tokens: number;
    output_tokens: number;
    requests: number;
    failures?: number;
  }>;
  by_model: Array<{
    provider: string;
    model: string;
    input_tokens: number;
    output_tokens: number;
    requests: number;
    /** ADR-051: failed requests, and averages over the successful ones in milliseconds. */
    failures?: number;
    latency_ms?: number;
    ttft_ms?: number;
  }>;
  by_tool?: Array<{ tool: string; requests: number; failures: number }>;
  balances: Array<{ provider: string; remaining: number; unit: string; checked: string }>;
}

export const fetchUsage = (days: number) => api<UsageView>(`/api/v1/usage?days=${days}`);
