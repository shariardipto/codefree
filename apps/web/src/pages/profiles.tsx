// SPDX-License-Identifier: Apache-2.0
// Profiles (doc/07-clients.md, dashboard): named model lists tools ask for as codefree/<name>. Pinned profiles try
// their models in order; auto picks among your connections. Models picks the default profile's model.

import type { Profile, SettingsChange } from '@codefree/sync';
import { IconButton } from '@codefree/ui';
import { type FormEvent, useState } from 'react';
import { useChange, useSettings } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { problemText } from '../lib/settings.js';

export function ProfilesPage() {
  const settings = useSettings();
  const change = useChange();
  const [name, setName] = useState('');
  const [models, setModels] = useState('');
  const [mode, setMode] = useState<'pinned' | 'auto'>('pinned');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const profiles = settings.data?.settings.profiles ?? [];

  const [renames, setRenames] = useState<Record<string, string>>({});
  /** A chain with one model moved up or down. */
  const moved = (p: Profile, at: number, by: number): Profile => {
    const models = [...p.models];
    const [m] = models.splice(at, 1);
    if (m) models.splice(Math.max(0, Math.min(models.length, at + by)), 0, m);
    return { ...p, models };
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(problemText(e));
    } finally {
      setBusy(false);
    }
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    const ids = [...new Set(models.split(/[\s,]+/).filter(Boolean))];
    if (mode === 'pinned' && ids.length === 0) return setError('A pinned profile needs at least one model.');
    const profile: Profile = { name: name.trim(), mode, models: ids.map((model) => ({ model })) };
    void run(async () => {
      await change([{ op: 'put_profile', profile }]);
      setName('');
      setModels('');
    });
  };

  return (
    <Page title="Profiles">
      {error && <Notice tone="error">{error}</Notice>}
      <Panel title="Your profiles">
        {profiles.length === 0 ? (
          <p className="text-sm">None yet. Picking a model on the Models page makes one.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {profiles.map((p) => (
              <li
                key={p.name}
                className="flex flex-col gap-2 border-b border-zinc-200 pb-2 dark:border-zinc-800"
              >
                <span>
                  <code>codefree/{p.name}</code> · {p.mode === 'pinned' ? 'fallback chain' : 'auto'}
                </span>
                {p.mode === 'pinned' && (
                  <ol className="cf-list" aria-label={`Order of codefree/${p.name}`}>
                    {p.models.map((m, i) => (
                      <li
                        key={`${m.model}/${m.connection_id ?? ''}`}
                        className="flex items-center justify-between gap-2"
                      >
                        <code>{m.model}</code>
                        <span className="flex gap-1">
                          <IconButton
                            label={`Move ${m.model} up in ${p.name}`}
                            disabled={busy || i === 0}
                            onClick={() =>
                              void run(() => change([{ op: 'put_profile', profile: moved(p, i, -1) }]))
                            }
                          >
                            ↑
                          </IconButton>
                          <IconButton
                            label={`Move ${m.model} down in ${p.name}`}
                            disabled={busy || i === p.models.length - 1}
                            onClick={() =>
                              void run(() => change([{ op: 'put_profile', profile: moved(p, i, 1) }]))
                            }
                          >
                            ↓
                          </IconButton>
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const to = (renames[p.name] ?? '').trim();
                    if (!to || to === p.name) return;
                    // A rename keeps the models and their order; the default profile follows it.
                    const changes: SettingsChange[] = [
                      { op: 'remove_profile', name: p.name },
                      { op: 'put_profile', profile: { ...p, name: to } },
                    ];
                    if (settings.data?.settings.preferences.default_profile === p.name)
                      changes.push({ op: 'set_preference', name: 'default_profile', value: to });
                    void run(() => change(changes));
                  }}
                >
                  <Field
                    label={`New name for ${p.name}`}
                    value={renames[p.name] ?? ''}
                    onChange={(e) => setRenames({ ...renames, [p.name]: e.target.value })}
                  />
                  <Button variant="secondary" type="submit" disabled={busy}>
                    Rename
                  </Button>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() => void run(() => change([{ op: 'remove_profile', name: p.name }]))}
                  >
                    Remove
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Add a profile">
        <form className="flex flex-col gap-4" onSubmit={add}>
          <Field
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            hint="Lowercase letters, digits and dashes."
          />
          <div className="flex flex-col gap-1">
            <label htmlFor="profile-mode" className="text-sm font-medium">
              Mode
            </label>
            <select
              id="profile-mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as 'pinned' | 'auto')}
              className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="pinned">Pinned: these models, in order</option>
              <option value="auto">Auto: the best one I have</option>
            </select>
          </div>
          <Field
            label="Models"
            value={models}
            onChange={(e) => setModels(e.target.value)}
            hint="Separated by commas."
          />
          <Button type="submit" className="self-start" disabled={busy || !name.trim()}>
            Save profile
          </Button>
        </form>
      </Panel>
    </Page>
  );
}
