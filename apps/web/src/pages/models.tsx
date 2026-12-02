// SPDX-License-Identifier: Apache-2.0
// Models (doc/07-clients.md, dashboard): the free models your connected providers offer, each marked a free model or
// a free plan by the free list (paid ones stay hidden: ADR-045), and the one to use. "Use" does what `codefree models use` does: the connection's chosen model, and the
// default profile's only model, so every app and tool picks it up (the simple flow: sign in, provider, key, model,
// use).
import type { Connection, Profile, SettingsChange } from '@codefree/sync';
import { IconButton, Switch } from '@codefree/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useChange, useSettings } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { type CatalogProvider, FREE_LABEL, freeModels } from '../lib/catalog.js';
import { problemText, refreshLists } from '../lib/settings.js';
import { BudgetPanel, FreeModelsTable, StrategyPanel } from './models-table.js';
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

  const queryClient = useQueryClient();
  const lists = settings.data?.lists ?? {};
  const providerOf = (c: Connection): CatalogProvider | undefined =>
    catalog.data?.catalog?.providers.find((p) => p.id === c.provider);
  // The catalog's models for the provider, with the free ones it listed for this key on the server (ADR-047),
  // unless the connection names its own.
  const modelsOf = (c: Connection): string[] =>
    c.models ?? [
      ...new Set([...(providerOf(c)?.models.map((m) => m.id) ?? []), ...(lists[c.id]?.models ?? [])]),
    ];
  const refresh = async (connection?: string) => {
    setBusy(true);
    setError(null);
    try {
      await refreshLists(connection);
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      setError(problemText(e));
    } finally {
      setBusy(false);
    }
  };
  // Lists over a day old are listed again once as the page opens (ADR-047): one request, whatever their number.
  const stale = (settings.data?.settings.connections ?? []).some(
    (c) => providerOf(c)?.free && Date.now() - (lists[c.id]?.listed_at ?? 0) > 86_400_000,
  );
  useEffect(() => {
    if (!stale || sessionStorage.getItem('codefree.lists-refreshed')) return;
    sessionStorage.setItem('codefree.lists-refreshed', '1');
    void refreshLists()
      .then(() => queryClient.invalidateQueries({ queryKey: ['settings'] }))
      .catch(() => undefined);
  }, [stale, queryClient]);
  const save = async (changes: SettingsChange[]) => {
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

  // Auto and Manual (ADR-048): Auto uses every free model best first; Manual, the ones turned on, in this order.
  const routing = doc?.routing ?? { mode: 'auto' as const, manual: [] };
  const freeEverywhere = connections.flatMap((c) => {
    const provider = providerOf(c);
    const own = c.provider === 'custom' || c.local === true || provider?.local === true;
    const ids = modelsOf(c);
    const list = own ? ids.map((id) => ({ id })) : freeModels(provider, ids, c.paid_models ?? []);
    return list.map((m) => ({ connection_id: c.id, model: m.id, label: `${c.label}: ${m.id}` }));
  });
  const labelOf = (e: { connection_id: string; model: string }) =>
    freeEverywhere.find((f) => f.connection_id === e.connection_id && f.model === e.model)?.label ?? e.model;
  const setMode = (mode: 'auto' | 'manual') => {
    const changes: SettingsChange[] = [{ op: 'set_mode', mode }];
    if (mode === 'manual' && routing.manual.length === 0)
      changes.push({
        op: 'set_manual',
        entries: freeEverywhere
          .slice(0, 60)
          .map((f) => ({ connection_id: f.connection_id, model: f.model, on: true })),
      });
    // The default profile follows the mode: a pinned one of that name gives way.
    if (doc?.profiles.some((p) => p.name === profileName))
      changes.push({ op: 'remove_profile', name: profileName });
    void save(changes);
  };
  const setManual = (entries: typeof routing.manual) => void save([{ op: 'set_manual', entries }]);
  const move = (at: number, by: number) => {
    const next = [...routing.manual];
    const [entry] = next.splice(at, 1);
    if (!entry) return;
    next.splice(Math.max(0, Math.min(next.length, at + by)), 0, entry);
    setManual(next);
  };

  return (
    <Page title="Models">
      <Panel title="Model mode">
        <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">Model mode</legend>
          <Button
            variant={routing.mode === 'auto' ? 'primary' : 'secondary'}
            aria-pressed={routing.mode === 'auto'}
            disabled={busy}
            onClick={() => setMode('auto')}
          >
            Auto
          </Button>
          <Button
            variant={routing.mode === 'manual' ? 'primary' : 'secondary'}
            aria-pressed={routing.mode === 'manual'}
            disabled={busy}
            onClick={() => setMode('manual')}
          >
            Manual
          </Button>
        </fieldset>
        <p className="cf-hint">
          {routing.mode === 'auto'
            ? `Auto uses every free model of your providers, best first: the largest models, then the best scores. Tools set up for codefree/${profileName} use it.`
            : 'Manual uses the models you turn on, in this order. The first one that answers is used.'}
        </p>
        {routing.mode === 'manual' && (
          <ol className="cf-list" aria-label="Manual order">
            {routing.manual.map((e, i) => (
              <li key={`${e.connection_id}/${e.model}`} className="flex items-center justify-between gap-2">
                <Switch
                  label={labelOf(e)}
                  checked={e.on}
                  disabled={busy}
                  onChange={(on) => setManual(routing.manual.map((x, j) => (j === i ? { ...x, on } : x)))}
                />
                <span className="flex gap-1">
                  <IconButton
                    label={`Move ${e.model} up`}
                    disabled={busy || i === 0}
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </IconButton>
                  <IconButton
                    label={`Move ${e.model} down`}
                    disabled={busy || i === routing.manual.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </IconButton>
                </span>
              </li>
            ))}
          </ol>
        )}
      </Panel>
      {routing.mode === 'auto' && <StrategyPanel />}
      <BudgetPanel />
      <FreeModelsTable />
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
      {!catalog.isPending && !catalog.data?.catalog && connections.length > 0 && (
        <Notice tone="warning">
          The catalog that says which models are free isn't available yet, so no model shows. It loads on its
          own.
        </Notice>
      )}
      {connections.length === 0 && <p>Connect a provider first, on the Providers page.</p>}
      {connections.length > 0 && (
        <Field label="Search models" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {connections.map((c) => {
        const query_ = query.trim().toLowerCase();
        const models = modelsOf(c).filter((m) => m.toLowerCase().includes(query_));
        const provider = providerOf(c);
        const own = c.provider === 'custom' || c.local === true || provider?.local === true;
        const list = own
          ? models.map((id) => ({ id, kind: undefined }))
          : freeModels(provider, models, c.paid_models ?? []);
        const note = provider?.free?.kind === 'plan' ? provider.free.billing_note : undefined;
        const group = () => (
          <section aria-label={`${c.label}: free models`} className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">
              Free models{' '}
              <span className="font-normal text-zinc-600 dark:text-zinc-400">({list.length})</span>
            </h3>
            {note && <p className="text-xs text-zinc-600 dark:text-zinc-400">{note}</p>}
            {list.length === 0 ? (
              <p className="text-sm text-zinc-600 dark:text-zinc-400">None{query_ ? ' match' : ''}.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {list.slice(0, 100).map(({ id, kind }) => {
                  const current = inUse?.model === id && inUse.connection_id === c.id;
                  return (
                    <li key={id} className="flex items-center justify-between gap-2">
                      <span className="flex flex-col">
                        <code className="text-sm">{id}</code>
                        <span className="text-xs text-zinc-600 dark:text-zinc-400">
                          {kind ? FREE_LABEL[kind] : 'Your server'}
                        </span>
                      </span>
                      {current ? (
                        <span className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
                          In use
                        </span>
                      ) : (
                        <Button variant="secondary" disabled={busy} onClick={() => void use(c, id)}>
                          Use
                        </Button>
                      )}
                    </li>
                  );
                })}
                {list.length > 100 && (
                  <li className="text-sm text-zinc-600 dark:text-zinc-400">
                    And {list.length - 100} more: search to find one.
                  </li>
                )}
              </ul>
            )}
          </section>
        );
        return (
          <Panel key={c.id} title={c.label}>
            {lists[c.id]?.error && <Notice tone="warning">{lists[c.id]?.error}</Notice>}
            {providerOf(c)?.free && (
              <div>
                <Button variant="secondary" disabled={busy} onClick={() => void refresh(c.id)}>
                  Refresh {c.label}'s models
                </Button>
              </div>
            )}
            {models.length === 0 && !query_ ? (
              <p className="text-sm">No models listed for this provider yet.</p>
            ) : (
              <div className="flex flex-col gap-4">{group()}</div>
            )}
          </Panel>
        );
      })}
    </Page>
  );
}
