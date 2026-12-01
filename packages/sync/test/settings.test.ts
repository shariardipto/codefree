// SPDX-License-Identifier: Apache-2.0
// The settings document (P5-02; ADR-042): every change, the checks, the size cap, and a change re-applied after a
// conflict.
import { describe, expect, it } from 'vitest';
import {
  applyChange,
  type Connection,
  checkSettings,
  emptySettings,
  SETTINGS_MAX_BYTES,
  type Settings,
  type SettingsChange,
  SettingsError,
  type SettingsStore,
  settingsBytes,
  updateSettings,
} from '../src/index.js';

const groq: Connection = { id: 'c-groq', provider: 'groq', label: 'Groq', enabled: true };
const apply = (settings: Settings, ...changes: SettingsChange[]) => changes.reduce(applyChange, settings);
const problem = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof SettingsError ? error.problem : 'other';
  }
  return undefined;
};

describe('the settings document', () => {
  it('connects, picks a model, turns models on, disables and disconnects', () => {
    const empty = emptySettings();
    const connected = apply(
      empty,
      { op: 'connect', connection: groq },
      { op: 'pick_model', id: 'c-groq', model: 'llama-3.3-70b' },
      { op: 'set_models', id: 'c-groq', models: ['llama-3.3-70b', 'qwen-coder', 'qwen-coder'] },
      { op: 'set_key_hint', id: 'c-groq', hint: 'x9Qa' },
      { op: 'enable', id: 'c-groq', enabled: false },
    );
    expect(connected.connections).toEqual([
      {
        ...groq,
        enabled: false,
        model: 'llama-3.3-70b',
        models: ['llama-3.3-70b', 'qwen-coder'],
        key_hint: 'x9Qa',
      },
    ]);
    // Clearing goes back to the defaults: every model, no chosen one.
    const cleared = apply(
      connected,
      { op: 'pick_model', id: 'c-groq', model: null },
      { op: 'set_models', id: 'c-groq', models: null },
    );
    expect(cleared.connections[0]).not.toHaveProperty('model');
    expect(cleared.connections[0]).not.toHaveProperty('models');
    expect(empty.connections).toEqual([]); // never changed in place
  });

  it('keeps profiles, aliases, MCP servers and preferences, and a disconnect leaves no dangling profile entry', () => {
    const settings = apply(
      emptySettings(),
      { op: 'connect', connection: groq },
      {
        op: 'put_profile',
        profile: {
          name: 'coding',
          mode: 'pinned',
          models: [{ model: 'qwen-coder', connection_id: 'c-groq' }],
        },
      },
      { op: 'put_alias', alias: { name: 'fast', target_kind: 'profile', target: 'coding' } },
      {
        op: 'put_mcp_server',
        server: { name: 'search', command: 'npx', args: ['-y', 'search-mcp'], env: ['SEARCH_KEY'] },
      },
      { op: 'set_preference', name: 'default_profile', value: 'coding' },
      { op: 'disconnect', id: 'c-groq' },
    );
    expect(settings.connections).toEqual([]);
    expect(settings.profiles).toEqual([{ name: 'coding', mode: 'pinned', models: [] }]);
    expect(settings.aliases.map((a) => a.name)).toEqual(['fast']);
    expect(settings.mcp_servers[0]?.env).toEqual(['SEARCH_KEY']);
    expect(settings.preferences).toEqual({ default_profile: 'coding' });
    const removed = apply(
      settings,
      { op: 'remove_profile', name: 'coding' },
      { op: 'remove_alias', name: 'fast' },
      { op: 'remove_mcp_server', name: 'search' },
      { op: 'set_preference', name: 'default_profile', value: null },
    );
    expect(removed).toEqual(emptySettings());
  });

  it('refuses what makes no sense, with the reason', () => {
    const settings = apply(emptySettings(), { op: 'connect', connection: groq });
    expect(problem(() => applyChange(settings, { op: 'connect', connection: groq }))).toBe('exists');
    expect(problem(() => applyChange(settings, { op: 'enable', id: 'nope', enabled: true }))).toBe(
      'not_found',
    );
    expect(problem(() => applyChange(settings, { op: 'remove_profile', name: 'nope' }))).toBe('not_found');
    expect(
      problem(() =>
        applyChange(settings, { op: 'connect', connection: { ...groq, id: 'c2', base_url: 'not a url' } }),
      ),
    ).toBe('invalid');
    expect(
      problem(() =>
        applyChange(settings, {
          op: 'put_mcp_server',
          server: { name: 'Bad Name', command: 'npx', args: [] },
        }),
      ),
    ).toBe('invalid');
    expect(problem(() => checkSettings({ ...settings, connections: [groq, groq] }))).toBe('invalid');
    expect(problem(() => checkSettings({ format: 2 }))).toBe('invalid');
  });

  it(`stays under ${SETTINGS_MAX_BYTES / 1024} KB, and says what to remove past it`, () => {
    let settings = emptySettings();
    const models = Array.from({ length: 100 }, (_, i) => `model-with-a-fairly-long-name-${i}`);
    expect(() => {
      for (let i = 0; i < 10; i++)
        settings = apply(
          settings,
          { op: 'connect', connection: { ...groq, id: `c${i}` } },
          { op: 'set_models', id: `c${i}`, models },
        );
    }).toThrow(/at most/);
    expect(settingsBytes(settings)).toBeLessThanOrEqual(SETTINGS_MAX_BYTES);
    // A typical account is far below it.
    const typical = apply(
      emptySettings(),
      ...['groq', 'openrouter', 'gemini'].map(
        (provider, i): SettingsChange => ({
          op: 'connect',
          connection: {
            id: `c${i}`,
            provider,
            label: provider,
            enabled: true,
            model: 'some-model',
            key_hint: 'abcd',
          },
        }),
      ),
    );
    expect(settingsBytes(typical)).toBeLessThan(1024);
  });
});

/** A store that holds one document and lets a test write to it "from another device" in between. */
function memoryStore() {
  let state = { settings: emptySettings(), version: 1 };
  const store: SettingsStore & { elsewhere?: () => void; writes: number } = {
    writes: 0,
    async read() {
      return { settings: state.settings, version: String(state.version) };
    },
    async write(settings, version) {
      store.elsewhere?.();
      store.elsewhere = undefined;
      if (version !== String(state.version)) return { ok: false };
      store.writes++;
      state = { settings, version: state.version + 1 };
      return { ok: true, version: String(state.version) };
    },
  };
  return { store, set: (settings: Settings) => (state = { settings, version: state.version + 1 }) };
}

describe('updateSettings', () => {
  it('writes a change with the version it read', async () => {
    const { store } = memoryStore();
    const { settings, version } = await updateSettings(store, [{ op: 'connect', connection: groq }]);
    expect(settings.connections.map((c) => c.id)).toEqual(['c-groq']);
    expect(version).toBe('2');
  });

  it('after a conflict, re-reads and re-applies the change on the newer document', async () => {
    const { store, set } = memoryStore();
    // Another device connects OpenRouter while this one connects Groq.
    store.elsewhere = () =>
      set(
        applyChange(emptySettings(), {
          op: 'connect',
          connection: { id: 'c-or', provider: 'openrouter', label: 'OpenRouter', enabled: true },
        }),
      );
    const { settings } = await updateSettings(store, [{ op: 'connect', connection: groq }]);
    expect(settings.connections.map((c) => c.id)).toEqual(['c-or', 'c-groq']);
    expect(store.writes).toBe(1);
  });

  it('gives up after a few conflicts in a row', async () => {
    const { store, set } = memoryStore();
    const original = store.write.bind(store);
    store.write = async (settings, version) => {
      set(emptySettings()); // always someone else first
      return original(settings, version);
    };
    await expect(updateSettings(store, [{ op: 'connect', connection: groq }])).rejects.toThrow(
      /kept changing/,
    );
  });
});

describe('the model mode (ADR-048)', () => {
  it("sets the mode and Manual's list as pure changes, keeping each when the other changes", () => {
    let s = applyChange(emptySettings(), { op: 'set_mode', mode: 'manual' });
    expect(s.routing).toEqual({ mode: 'manual', manual: [] });
    s = applyChange(s, { op: 'set_manual', entries: [{ connection_id: 'c1', model: 'm', on: true }] });
    expect(s.routing).toEqual({ mode: 'manual', manual: [{ connection_id: 'c1', model: 'm', on: true }] });
    s = applyChange(s, { op: 'set_mode', mode: 'auto' });
    expect(s.routing?.manual).toHaveLength(1);
    const many = Array.from({ length: 61 }, (_, i) => ({ connection_id: 'c1', model: `m${i}`, on: true }));
    expect(() => applyChange(s, { op: 'set_manual', entries: many })).toThrow();
  });
});
