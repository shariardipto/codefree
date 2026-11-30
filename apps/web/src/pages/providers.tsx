// SPDX-License-Identifier: Apache-2.0
// Providers (doc/07-clients.md, web app): the signed catalog with filters, each provider's facts, "Get a key" and
// Connect, and the user's own connections with a Test button where the provider allows browser calls.
import { type AuthSpec, listModels } from '@codefree/adapters';
import type { ConnectionData } from '@codefree/sync';
import { keyHint } from '@codefree/sync';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';
import { useApp, useItems } from '../app/state.js';
import { Badge, Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { type CatalogProvider, fetchCatalog, isFree, modelEntry, worksInBrowser } from '../lib/catalog.js';
import { removeItem, saveItem } from '../lib/items.js';

const authOf = (p: CatalogProvider): AuthSpec =>
  p.auth.type === 'header' || p.auth.type === 'query'
    ? { type: p.auth.type, name: p.auth.name ?? '' }
    : p.auth.type === 'none'
      ? { type: 'none' }
      : { type: 'bearer' };

function priceRange(p: CatalogProvider): string | null {
  const inputs = p.models.map((m) => m.pricing?.input).filter((v): v is number => v !== undefined);
  if (inputs.length === 0) return null;
  const low = Math.min(...inputs);
  const high = Math.max(...inputs);
  const usd = (n: number) => (n === 0 ? 'free' : `$${n}`);
  return low === high ? `${usd(low)} per 1M input tokens` : `${usd(low)}–${usd(high)} per 1M input tokens`;
}

export function useCatalog() {
  return useQuery({ queryKey: ['catalog'], queryFn: fetchCatalog, staleTime: 60 * 60 * 1000 });
}

function ConnectForm({ provider, onDone }: { provider: CatalogProvider; onDone: () => void }) {
  const app = useApp();
  const params = provider.base_url_params ?? [];
  const [label, setLabel] = useState(provider.name);
  const [secret, setSecret] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [models, setModels] = useState(provider.models.map((m) => m.id).join('\n'));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsKey = provider.auth.type !== 'none';

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!app.keys) return;
    const ids = [...new Set(models.split(/[\s,]+/).filter(Boolean))];
    if (ids.length === 0) return setError('Name at least one model.');
    if (params.some((p) => !values[p]?.trim())) return setError('Fill in every field.');
    setBusy(true);
    try {
      const baseUrl = params.reduce(
        (url, p) => url.replace(`{${p}}`, encodeURIComponent(values[p]?.trim() ?? '')),
        provider.base_url,
      );
      const data: ConnectionData = {
        provider: provider.id,
        label: label.trim() || provider.name,
        ...(params.length > 0 ? { base_url: baseUrl } : {}),
        models: ids.map((id) => {
          const known = provider.models.find((m) => m.id === id);
          return known ? modelEntry(known) : { id, context_window: 128_000, tools: true, assumed: true };
        }),
        ...(provider.local ? { local: true } : {}),
      };
      const connectionId = await saveItem(app.keys, app.deviceId, 'connection', data);
      if (needsKey && secret) {
        await saveItem(app.keys, app.deviceId, 'credential', {
          connection_id: connectionId,
          secret,
          hint: keyHint(secret),
        });
      }
      setSecret('');
      app.changed();
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Panel title={`Connect ${provider.name}`}>
      <form className="flex flex-col gap-4" onSubmit={save}>
        <Field label="Name" value={label} onChange={(e) => setLabel(e.target.value)} />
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
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            hint="Encrypted here before it's saved. You can add it later on the Keys page."
          />
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="connect-models" className="text-sm font-medium">
            Models
          </label>
          <textarea
            id="connect-models"
            rows={4}
            value={models}
            onChange={(e) => setModels(e.target.value)}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            One per line. The catalog's facts are used where it knows a model.
          </p>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save connection'}
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function YourConnections({ catalog }: { catalog: CatalogProvider[] }) {
  const app = useApp();
  const items = useItems();
  const [results, setResults] = useState<Record<string, string>>({});
  const connections = items.data?.of('connection') ?? [];
  const credentials = items.data?.of('credential') ?? [];
  if (connections.length === 0) return <p className="text-sm">No connections yet. Pick a provider below.</p>;

  const test = async (connectionId: string, provider: CatalogProvider, baseUrl: string) => {
    const credential = credentials.find((c) => c.data.connection_id === connectionId);
    setResults((r) => ({ ...r, [connectionId]: 'Testing…' }));
    try {
      const models = await listModels(
        {
          protocol: provider.protocol as never,
          baseUrl,
          auth: authOf(provider),
          ...(provider.browser?.extra_headers ? { headers: provider.browser.extra_headers } : {}),
        },
        credential ? { apiKey: credential.data.secret } : {},
      );
      setResults((r) => ({ ...r, [connectionId]: `Works: ${models.length} models.` }));
    } catch (e) {
      setResults((r) => ({ ...r, [connectionId]: `Failed: ${e instanceof Error ? e.message : String(e)}` }));
    }
  };

  const remove = async (connectionId: string) => {
    for (const c of credentials.filter((c) => c.data.connection_id === connectionId))
      await removeItem(app.deviceId, c.itemId);
    await removeItem(app.deviceId, connectionId);
    app.changed();
  };

  return (
    <ul className="flex flex-col gap-2" aria-label="Your connections">
      {connections.map((conn) => {
        const provider = catalog.find((p) => p.id === conn.data.provider);
        const key = credentials.find((c) => c.data.connection_id === conn.itemId);
        const browser = provider ? worksInBrowser(provider) : false;
        return (
          <li
            key={conn.itemId}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800"
          >
            <div>
              <p className="font-medium">{conn.data.label}</p>
              <p className="text-sm text-zinc-600 dark:text-zinc-400">
                {conn.data.models.length} model{conn.data.models.length === 1 ? '' : 's'} ·{' '}
                {key ? `key ${key.data.hint}` : 'no key'}
              </p>
              {results[conn.itemId] && (
                <p role="status" className="text-sm">
                  {results[conn.itemId]}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              {provider && browser ? (
                <Button
                  variant="secondary"
                  onClick={() => void test(conn.itemId, provider, conn.data.base_url ?? provider.base_url)}
                >
                  Test
                </Button>
              ) : (
                <span className="text-sm text-zinc-600 dark:text-zinc-400">
                  Test it with <code>codefree providers test</code>
                </span>
              )}
              <Button variant="ghost" onClick={() => void remove(conn.itemId)}>
                Remove
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function ProvidersPage() {
  const catalog = useCatalog();
  const [query, setQuery] = useState('');
  const [onlyBrowser, setOnlyBrowser] = useState(false);
  const [onlyLocal, setOnlyLocal] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [protocol, setProtocol] = useState('');
  const [connecting, setConnecting] = useState<CatalogProvider | null>(null);
  const all = catalog.data?.catalog?.providers ?? [];
  const protocols = useMemo(() => [...new Set(all.map((p) => p.protocol))].sort(), [all]);
  const shown = all.filter(
    (p) =>
      (!query || `${p.name} ${p.id}`.toLowerCase().includes(query.toLowerCase())) &&
      (!onlyBrowser || worksInBrowser(p)) &&
      (!onlyLocal || p.local === true) &&
      (!onlyFree || isFree(p)) &&
      (!protocol || p.protocol === protocol),
  );

  return (
    <Page title="Providers">
      <Panel title="Your connections">
        <YourConnections catalog={all} />
      </Panel>
      {connecting && <ConnectForm provider={connecting} onDone={() => setConnecting(null)} />}
      <search className="flex flex-wrap items-end gap-4">
        <Field
          label="Search providers"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor="protocol" className="text-sm font-medium">
            Protocol
          </label>
          <select
            id="protocol"
            value={protocol}
            onChange={(e) => setProtocol(e.target.value)}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            <option value="">Any</option>
            {protocols.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        {(
          [
            ['Works in the browser', onlyBrowser, setOnlyBrowser],
            ['Runs on my machine', onlyLocal, setOnlyLocal],
            ['Has a free tier', onlyFree, setOnlyFree],
          ] as const
        ).map(([label, value, set]) => (
          <label key={label} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
            {label}
          </label>
        ))}
      </search>
      {catalog.isPending && <p role="status">Loading the catalog…</p>}
      {catalog.data?.problem === 'bad_signature' && (
        <Notice tone="warning">A newer catalog failed its signature check and was ignored.</Notice>
      )}
      {catalog.data && !catalog.data.catalog && (
        <Notice tone="warning">The catalog can't be loaded right now. Your connections still work.</Notice>
      )}
      <ul className="grid gap-3 sm:grid-cols-2" aria-label="Catalog">
        {shown.map((p) => {
          const price = priceRange(p);
          return (
            <li
              key={p.id}
              className="flex flex-col gap-2 rounded-md border border-zinc-200 p-4 dark:border-zinc-800"
            >
              <h2 className="font-semibold">{p.name}</h2>
              <div className="flex flex-wrap gap-1">
                <Badge>{p.protocol}</Badge>
                {worksInBrowser(p) ? (
                  <Badge tone="good">Works in the browser</Badge>
                ) : (
                  <Badge>CLI only</Badge>
                )}
                {p.local && <Badge>Runs on your machine</Badge>}
                {p.data_policy?.trains_on_inputs === false && (
                  <Badge tone="good">Doesn't train on inputs</Badge>
                )}
                {p.data_policy?.trains_on_inputs === true && <Badge tone="warn">May train on inputs</Badge>}
                {p.status === 'unverified' && <Badge>Unverified</Badge>}
              </div>
              <p className="text-sm text-zinc-700 dark:text-zinc-300">
                {p.models.length > 0
                  ? `${p.models.length} models in the catalog`
                  : 'Models are found when you connect'}
                {price ? ` · ${price}` : ''}
              </p>
              {p.free_tier && (
                <p className="text-sm">
                  Free tier
                  {p.free_tier.rpd !== undefined ? `: ${p.free_tier.rpd} requests a day` : ''}
                  {p.free_tier.verified ? ` (checked ${p.free_tier.verified})` : ''}
                </p>
              )}
              <div className="mt-auto flex gap-2">
                {p.auth.key_url && (
                  <a
                    className="inline-flex items-center rounded-md px-3 py-2 text-sm underline"
                    href={p.auth.key_url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Get a key
                  </a>
                )}
                <Button variant="secondary" onClick={() => setConnecting(p)}>
                  Connect {p.name}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
