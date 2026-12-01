// SPDX-License-Identifier: Apache-2.0
// Profiles (doc/07-clients.md, dashboard): named model lists tools ask for as codefree/<name>. Pinned profiles try
// their models in order; auto picks among your connections. Models picks the default profile's model.
import type { Profile } from '@codefree/sync';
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
              <li key={p.name} className="flex items-center justify-between gap-2">
                <span>
                  <code>codefree/{p.name}</code> · {p.mode} ·{' '}
                  {p.models.map((m) => m.model).join(' → ') || 'every model'}
                </span>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => void run(() => change([{ op: 'remove_profile', name: p.name }]))}
                >
                  Remove
                </Button>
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
