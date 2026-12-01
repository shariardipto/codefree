// SPDX-License-Identifier: Apache-2.0
// Models (doc/07-clients.md, dashboard): the models your connected providers offer, and the one to use. "Use" does
// what `codefree models use` does: the connection's chosen model, and the default profile's only model, so every
// app and tool picks it up (the simple flow: sign in, provider, key, model, use).
import type { Connection, Profile, SettingsChange } from '@codefree/sync';
import { useState } from 'react';
import { useChange, useSettings } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { problemText } from '../lib/settings.js';
import { useCatalog } from './providers.js';

export function ModelsPage() {
  const settings = useSettings();
  const catalog = useCatalog();
  const change = useChange();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const doc = settings.data?.settings;
  const preferred = doc?.preferences.default_profile;
  const profileName =
    (typeof preferred === 'string' ? preferred : undefined) ?? doc?.profiles[0]?.name ?? 'coding';
  const inUse = doc?.profiles.find((p) => p.name === profileName)?.models[0];

  const modelsOf = (c: Connection): string[] => {
    const known =
      catalog.data?.catalog?.providers.find((p) => p.id === c.provider)?.models.map((m) => m.id) ?? [];
    return c.models ?? known;
  };
  const use = async (connection: Connection, model: string) => {
    const profile: Profile = {
      name: profileName,
      mode: 'pinned',
      models: [{ model, connection_id: connection.id }],
    };
    const changes: SettingsChange[] = [
      { op: 'pick_model', id: connection.id, model },
      { op: 'put_profile', profile },
      { op: 'set_preference', name: 'default_profile', value: profileName },
    ];
    setBusy(true);
    setError(null);
    try {
      await change(changes);
    } catch (e) {
      setError(problemText(e));
    } finally {
      setBusy(false);
    }
  };
  const connections = (doc?.connections ?? []).filter((c) => c.enabled);

  return (
    <Page title="Models">
      {inUse ? (
        <Notice>
          In use: <strong>{inUse.model}</strong>, as codefree/{profileName}. Tools you set up use it.
        </Notice>
      ) : (
        <Notice>
          Pick the model to use. Tools you set up with the CLI will use it, as codefree/{profileName}.
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {connections.length === 0 && <p>Connect a provider first, on the Providers page.</p>}
      {connections.length > 0 && (
        <Field label="Search models" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {connections.map((c) => {
        const models = modelsOf(c).filter((m) => m.toLowerCase().includes(query.trim().toLowerCase()));
        return (
          <Panel key={c.id} title={c.label}>
            {models.length === 0 ? (
              <p className="text-sm">No models listed for this provider yet.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {models.slice(0, 100).map((m) => {
                  const current = inUse?.model === m && inUse.connection_id === c.id;
                  return (
                    <li key={m} className="flex items-center justify-between gap-2">
                      <code className="text-sm">{m}</code>
                      {current ? (
                        <span className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
                          In use
                        </span>
                      ) : (
                        <Button variant="secondary" disabled={busy} onClick={() => void use(c, m)}>
                          Use
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        );
      })}
    </Page>
  );
}
