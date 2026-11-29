// SPDX-License-Identifier: Apache-2.0
// Profiles (doc/07-clients.md, web app; doc/04-gateway.md, profiles): an ordered list of models, pinned (the first
// that works) or auto (the router picks). Reordering uses buttons, so it works from the keyboard.
import type { ProfileData } from '@codefree/sync';
import { type FormEvent, useState } from 'react';
import { useApp, useItems } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { type Item, removeItem, saveItem } from '../lib/items.js';

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

type Entry = ProfileData['models'][number];

function Editor({ existing, onDone }: { existing: Item<'profile'> | null; onDone: () => void }) {
  const app = useApp();
  const items = useItems();
  const connections = items.data?.of('connection') ?? [];
  const profiles = items.data?.of('profile') ?? [];
  const [name, setName] = useState(existing?.data.name ?? '');
  const [mode, setMode] = useState<ProfileData['mode']>(existing?.data.mode ?? 'pinned');
  const [models, setModels] = useState<Entry[]>(existing?.data.models ?? []);
  const [pick, setPick] = useState('');
  const [error, setError] = useState<string | null>(null);

  const options = connections.flatMap((c) =>
    c.data.models.map((m) => ({
      value: `${c.itemId}|${m.id}`,
      label: `${c.data.label} · ${m.id}`,
      connection: c.itemId,
      model: m.id,
    })),
  );
  const labelOf = (e: Entry) =>
    options.find((o) => o.connection === e.connection_id && o.model === e.model)?.label ?? e.model;

  const move = (index: number, by: number) => {
    const next = [...models];
    const [entry] = next.splice(index, 1);
    if (entry) next.splice(index + by, 0, entry);
    setModels(next);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!app.keys) return;
    if (!NAME.test(name))
      return setError('Use lowercase letters, digits and dashes, starting with a letter or digit.');
    if (models.length === 0) return setError('Add at least one model.');
    const clash = profiles.find((p) => p.data.name === name && p.itemId !== existing?.itemId);
    if (clash) return setError(`There is already a profile called ${name}.`);
    const data: ProfileData = { ...(existing?.data ?? {}), name, mode, models };
    await saveItem(app.keys, app.deviceId, 'profile', data, existing?.itemId);
    app.changed();
    onDone();
  };

  return (
    <Panel title={existing ? `Edit codefree/${existing.data.name}` : 'New profile'}>
      <form className="flex flex-col gap-4" onSubmit={save}>
        <Field
          label="Profile name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          hint={`Tools call it as codefree/${name || 'name'}.`}
        />
        <fieldset className="flex gap-4 text-sm">
          <legend className="mb-1 font-medium">Routing</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="mode" checked={mode === 'pinned'} onChange={() => setMode('pinned')} />
            Pinned: the first model that works
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="mode" checked={mode === 'auto'} onChange={() => setMode('auto')} />
            Auto: the router picks
          </label>
        </fieldset>
        <ol className="flex flex-col gap-2" aria-label="Models in order">
          {models.map((entry, index) => (
            <li
              key={`${entry.connection_id}|${entry.model}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 px-3 py-2 dark:border-zinc-800"
            >
              <span>
                {index + 1}. {labelOf(entry)}
              </span>
              <span className="flex gap-1">
                <Button
                  variant="ghost"
                  aria-label={`Move ${labelOf(entry)} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  Up
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Move ${labelOf(entry)} down`}
                  disabled={index === models.length - 1}
                  onClick={() => move(index, 1)}
                >
                  Down
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Remove ${labelOf(entry)}`}
                  onClick={() => setModels(models.filter((_, i) => i !== index))}
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ol>
        {options.length === 0 ? (
          <Notice>Connect a provider first; its models show up here.</Notice>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="add-model" className="text-sm font-medium">
                Add a model
              </label>
              <select
                id="add-model"
                value={pick}
                onChange={(e) => setPick(e.target.value)}
                className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              >
                <option value="">Choose…</option>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <Button
              variant="secondary"
              disabled={!pick}
              onClick={() => {
                const option = options.find((o) => o.value === pick);
                if (
                  option &&
                  !models.some((m) => m.connection_id === option.connection && m.model === option.model)
                )
                  setModels([...models, { model: option.model, connection_id: option.connection }]);
                setPick('');
              }}
            >
              Add
            </Button>
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex gap-2">
          <Button type="submit">Save profile</Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

export function ProfilesPage() {
  const app = useApp();
  const items = useItems();
  const profiles = items.data?.of('profile') ?? [];
  const [editing, setEditing] = useState<Item<'profile'> | 'new' | null>(null);

  return (
    <Page title="Profiles">
      {editing ? (
        <Editor existing={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
      ) : (
        <Button className="self-start" onClick={() => setEditing('new')}>
          New profile
        </Button>
      )}
      <Panel title="Your profiles">
        {profiles.length === 0 ? (
          <p className="text-sm">
            No profiles yet. A profile is the model name your tools use, like codefree/coding.
          </p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Your profiles">
            {profiles.map((p) => (
              <li
                key={p.itemId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800"
              >
                <div>
                  <p className="font-medium">codefree/{p.data.name}</p>
                  <p className="text-sm text-zinc-600 dark:text-zinc-400">
                    {p.data.mode} · {p.data.models.map((m) => m.model).join(' → ')}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => setEditing(p)}>
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      await removeItem(app.deviceId, p.itemId);
                      app.changed();
                    }}
                  >
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </Page>
  );
}
