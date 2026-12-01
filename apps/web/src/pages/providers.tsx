// SPDX-License-Identifier: Apache-2.0
// Providers (doc/07-clients.md, dashboard; ADR-040, ADR-041): your connections, each with its key's last four
// characters, Turn off or on, Replace key and Disconnect; and the signed catalog, to connect one with your key. The
// key goes to Codefree once, sealed there; the page never gets it back.
import type { Connection } from '@codefree/sync';
import { keyHint } from '@codefree/sync';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';
import { useChange, useSettings } from '../app/state.js';
import { Badge, Button, Field, Notice, Page, Panel } from '../components/ui.js';
import {
  type CatalogProvider,
  disabledNotice,
  fetchCatalog,
  offeredProviders,
  visibleProviders,
} from '../lib/catalog.js';
import { problemText } from '../lib/settings.js';

/**
 * The signed catalog. A good one stays for an hour (the loader itself refreshes it at most daily); a missing one is
 * asked for again on the next page or when the window regains focus, so a catalog published meanwhile shows up.
 */
export function useCatalog() {
  return useQuery({
    queryKey: ['catalog'],
    queryFn: fetchCatalog,
    staleTime: (query) => (query.state.data?.catalog ? 60 * 60 * 1000 : 0),
    refetchOnWindowFocus: (query) => !query.state.data?.catalog,
  });
}

/** One of your connections. */
function Connected({
  connection,
  hint,
  provider,
}: {
  connection: Connection;
  hint?: string;
  provider?: CatalogProvider;
}) {
  const change = useChange();
  const [replacing, setReplacing] = useState(false);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
  const notice = disabledNotice(provider);
  return (
    <li className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{connection.label}</strong>
        <span className="text-sm text-zinc-600 dark:text-zinc-400">{connection.provider}</span>
        {!connection.enabled && <Badge>Turned off</Badge>}
        <span className="text-sm">
          {hint
            ? `Key …${hint}`
            : provider?.auth.type === 'none' || provider?.free?.keyless
              ? 'No key needed'
              : 'No key yet'}
        </span>
        {connection.model && <span className="text-sm">Model: {connection.model}</span>}
      </div>
      {notice && <Notice tone="warning">{notice}</Notice>}
      {connection.paid_plan && (
        <Notice tone="warning">
          This key looks like a paid plan ({connection.paid_plan.detail}), so requests may be billed. Keep
          billing off on this account to stay free.
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void run(() => change([{ op: 'enable', id: connection.id, enabled: !connection.enabled }]))
          }
        >
          {connection.enabled ? 'Turn off' : 'Turn on'}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => setReplacing(!replacing)}>
          {hint ? 'Replace key' : 'Add key'}
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() =>
            void run(() => change([{ op: 'disconnect', id: connection.id }], { remove: [connection.id] }))
          }
        >
          Disconnect
        </Button>
      </div>
      {replacing && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const value = key.trim();
            if (!value) return;
            void run(async () => {
              await change([{ op: 'set_key_hint', id: connection.id, hint: keyHint(value) }], {
                set: [{ ref: connection.id, value }],
              });
              setKey('');
              setReplacing(false);
            });
          }}
        >
          <Field
            label={`API key for ${connection.label}`}
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit" disabled={busy || !key.trim()}>
            Save key
          </Button>
        </form>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </li>
  );
}

/** Connect a catalog provider, or any OpenAI-compatible address (`provider` undefined). */
function ConnectForm({ provider, onDone }: { provider?: CatalogProvider; onDone: () => void }) {
  const change = useChange();
  const params = provider?.base_url_params ?? [];
  const [label, setLabel] = useState(provider?.name ?? 'My endpoint');
  const [baseUrl, setBaseUrl] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [key, setKey] = useState('');
  const [models, setModels] = useState('');
  // A server on the user's own computer or network (Ollama, LM Studio): the gateway's URL guard lets it through.
  const [onThisNetwork, setOnThisNetwork] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A provider the free list marks keyless connects in one step, with no key (ADR-046).
  const needsKey = provider?.auth.type !== 'none' && provider?.free?.keyless !== true;
  const billingNote = provider?.free?.kind === 'plan' ? provider.free.billing_note : undefined;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (params.some((p) => !values[p]?.trim())) return setError('Fill in every field.');
    if (!provider && !/^https?:\/\//.test(baseUrl.trim()))
      return setError('Give the address, starting with https://.');
    const ids = [...new Set(models.split(/[\s,]+/).filter(Boolean))];
    // With no model list (another address, or no catalog yet), a connection needs a model named, or nothing can use it.
    if (ids.length === 0 && (!provider || provider.models.length === 0))
      return setError(
        provider
          ? `Name the model to use: ${provider.name}'s model list isn't available here yet.`
          : 'Name at least one model this address serves.',
      );
    const url = provider
      ? params.reduce(
          (u, p) => u.replace(`{${p}}`, encodeURIComponent(values[p]?.trim() ?? '')),
          provider.base_url,
        )
      : baseUrl.trim();
    const secret = key.trim();
    const connection: Connection = {
      id: crypto.randomUUID(),
      provider: provider?.id ?? 'custom',
      label: label.trim() || provider?.name || 'My endpoint',
      ...(provider && params.length === 0 ? {} : { base_url: url }),
      ...(provider?.local || (!provider && onThisNetwork) ? { local: true } : {}),
      enabled: true,
      ...(ids.length > 0 ? { models: ids, model: ids[0] } : {}),
      ...(secret ? { key_hint: keyHint(secret) } : {}),
    };
    setBusy(true);
    try {
      await change(
        [{ op: 'connect', connection }],
        secret ? { set: [{ ref: connection.id, value: secret }] } : {},
      );
      onDone();
    } catch (e) {
      setError(problemText(e));
      setBusy(false);
    }
  };

  return (
    <Panel title={provider ? `Connect ${provider.name}` : 'Connect another address'}>
      <form className="flex flex-col gap-4" onSubmit={save}>
        {billingNote && <Notice tone="warning">{billingNote}</Notice>}
        {provider?.free?.note && (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{provider.free.note}</p>
        )}
        <Field label="Name" value={label} onChange={(e) => setLabel(e.target.value)} />
        {!provider && (
          <Field
            label="Address"
            placeholder="https://api.example.com/v1"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            hint="Any OpenAI-compatible API."
          />
        )}
        {params.map((p) => (
          <Field
            key={p}
            label={p.replace(/_/g, ' ')}
            value={values[p] ?? ''}
            onChange={(e) => setValues({ ...values, [p]: e.target.value })}
          />
        ))}
        {needsKey && (
          <Field
            label="API key"
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            hint={
              <>
                Stored encrypted; only your own apps get it back.{' '}
                {provider?.auth.key_url && (
                  <a className="underline" href={provider.auth.key_url} rel="noreferrer" target="_blank">
                    Get a key
                  </a>
                )}
              </>
            }
          />
        )}
        {(!provider || provider.models.length === 0) && (
          <Field
            label="Models"
            value={models}
            onChange={(e) => setModels(e.target.value)}
            hint={
              provider
                ? 'The model to use, as the provider names it (more than one: separate them with commas).'
                : 'Separated by commas.'
            }
          />
        )}
        {!provider && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={onThisNetwork}
              onChange={(e) => setOnThisNetwork(e.target.checked)}
            />
            On my computer or network (like Ollama or LM Studio)
          </label>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? 'Connecting…' : 'Connect'}
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

export function ProvidersPage() {
  const settings = useSettings();
  const catalog = useCatalog();
  const [query, setQuery] = useState('');
  // The provider being connected, by id: the form follows the current list, so a catalog that arrives meanwhile
  // brings its models (and no model field).
  const [connecting, setConnecting] = useState<string | null>(null);
  // While no signed catalog is there (or it can't be read), the registry's providers built into the app stand in.
  const { providers, builtIn } = offeredProviders(catalog.data?.catalog);
  const shown = useMemo(
    () =>
      visibleProviders(providers, {
        query,
        // Only free providers and the user's own servers, once the catalog says which are free (ADR-045).
        onlyFree: !builtIn,
        onlyLocal: false,
        protocol: '',
      }).slice(0, 60),
    [providers, query, builtIn],
  );
  const connectingProvider =
    connecting && connecting !== 'custom' ? providers.find((p) => p.id === connecting) : undefined;
  const connections = settings.data?.settings.connections ?? [];
  const hints = new Map(settings.data?.keys.map((k) => [k.ref, k.hint]));

  return (
    <Page title="Providers">
      {settings.isError && <Notice tone="error">{problemText(settings.error)}</Notice>}
      <Panel title="Your providers">
        {connections.length === 0 ? (
          <p className="text-sm">None yet. Pick one below and paste your key.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {connections.map((c) => (
              <Connected
                key={c.id}
                connection={c}
                {...(hints.get(c.id) ? { hint: hints.get(c.id) as string } : {})}
                {...(providers.find((p) => p.id === c.provider)
                  ? { provider: providers.find((p) => p.id === c.provider) as CatalogProvider }
                  : {})}
              />
            ))}
          </ul>
        )}
      </Panel>
      {connecting ? (
        <ConnectForm
          key={connecting}
          {...(connectingProvider ? { provider: connectingProvider } : {})}
          onDone={() => setConnecting(null)}
        />
      ) : (
        <Panel title="Add a provider">
          <div className="flex flex-wrap items-end gap-4">
            <Field label="Search providers" value={query} onChange={(e) => setQuery(e.target.value)} />
            <Button variant="secondary" onClick={() => setConnecting('custom')}>
              Another address
            </Button>
          </div>
          {catalog.isPending && <p role="status">Loading the catalog…</p>}
          {!catalog.isPending && builtIn && (
            <Notice tone="warning">
              The model lists aren't available yet, so name the model you want when you connect.
            </Notice>
          )}
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {shown.map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 p-2 dark:border-zinc-800"
              >
                <span>
                  {p.name}
                  {p.free && (
                    <span className="ml-2 text-sm text-emerald-700 dark:text-emerald-400">
                      {p.free.kind === 'plan' ? 'free plan' : 'free models'}
                      {p.free.keyless ? ', no key needed' : ''}
                    </span>
                  )}
                </span>
                <Button variant="secondary" onClick={() => setConnecting(p.id)}>
                  Connect
                </Button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </Page>
  );
}
