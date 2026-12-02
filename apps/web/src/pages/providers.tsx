// SPDX-License-Identifier: Apache-2.0
// Providers (doc/07-clients.md, dashboard; ADR-040, ADR-041): your connections, each with its key's last four
// characters, Turn off or on, Replace key and Disconnect; and the signed catalog, to connect one with your key. The
// key goes to Codefree once, sealed there; the page never gets it back.
import type { Connection } from '@codefree/sync';
import { keyHint, parseKeyFile } from '@codefree/sync';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';
import { useChange, useSettings } from '../app/state.js';
import { Badge, Button, Field, Notice, Page, Panel } from '../components/ui.js';
import {
  type CatalogProvider,
  disabledNotice,
  fetchCatalog,
  isFree,
  offeredProviders,
  visibleProviders,
} from '../lib/catalog.js';
import { desktopBridge } from '../lib/desktop.js';
import { problemText, refreshLists } from '../lib/settings.js';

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
  list,
  onAddKey,
}: {
  connection: Connection;
  hint?: string;
  provider?: CatalogProvider;
  /** The server's last model list for this key (ADR-047): its health. */
  list?: { models: string[]; error?: string; listed_at: number };
  onAddKey?: () => void;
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
  const [capsOpen, setCapsOpen] = useState(false);
  const [requests, setRequests] = useState(String(connection.caps?.requests_per_month ?? ''));
  const [tokens, setTokens] = useState(String(connection.caps?.tokens_per_month ?? ''));
  const saveCaps = () => {
    const whole = (v: string) => (/^\d+$/.test(v.trim()) && Number(v) > 0 ? Number(v) : undefined);
    const r = whole(requests);
    const k = whole(tokens);
    const caps =
      r || k ? { ...(r ? { requests_per_month: r } : {}), ...(k ? { tokens_per_month: k } : {}) } : null;
    void run(async () => {
      await change([{ op: 'set_caps', id: connection.id, caps }]);
      setCapsOpen(false);
    });
  };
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
      <p className="cf-hint" data-testid="key-health">
        {list ? (
          list.error ? (
            <>
              <Badge tone="warn">Failing</Badge> {list.error} Checked{' '}
              {new Date(list.listed_at).toLocaleString()}.
            </>
          ) : (
            <>
              <Badge tone="good">Healthy</Badge> {list.models.length} free models listed{' '}
              {new Date(list.listed_at).toLocaleString()}.
            </>
          )
        ) : (
          'Not checked yet.'
        )}
        {connection.caps &&
          ` Caps: ${connection.caps.requests_per_month ?? 'no limit on'} requests and ${connection.caps.tokens_per_month ?? 'no limit on'} tokens a month.`}
      </p>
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
        {onAddKey && hint && (
          <Button variant="secondary" disabled={busy} onClick={onAddKey}>
            Add another key
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={() => setCapsOpen(!capsOpen)}>
          Monthly caps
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
      {capsOpen && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            saveCaps();
          }}
        >
          <Field
            label={`Requests a month for ${connection.label}`}
            inputMode="numeric"
            value={requests}
            onChange={(e) => setRequests(e.target.value)}
            hint="Empty for no cap. Counted on each of your devices."
          />
          <Field
            label={`Tokens a month for ${connection.label}`}
            inputMode="numeric"
            value={tokens}
            onChange={(e) => setTokens(e.target.value)}
          />
          <Button type="submit" disabled={busy}>
            Save caps
          </Button>
        </form>
      )}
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

/** The local API key for apps, in the desktop app (ADR-050): shown on request, copied, or replaced. */
function ApiKeyPanel() {
  const bridge = desktopBridge();
  const [shown, setShown] = useState<{ base_url: string; key: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (!bridge?.apiKey) return null;
  const get = async (rotate = false) => {
    const answer = await bridge.apiKey?.(rotate);
    if (!answer) return setNote('Sign in with the CLI first.');
    setShown(answer);
    return answer;
  };
  return (
    <Panel title="API key for apps">
      <p className="cf-hint">
        One key for apps you point at Codefree yourself, through the gateway on this computer. It stays on
        this device.
      </p>
      {shown && (
        <p>
          Base URL <code>{shown.base_url}</code>, key <code>{shown.key}</code>
        </p>
      )}
      {note && <Notice>{note}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void get()}>
          Show
        </Button>
        <Button
          variant="secondary"
          onClick={() =>
            void get().then(async (answer) => {
              if (!answer) return;
              await navigator.clipboard.writeText(answer.key);
              setNote('Copied.');
            })
          }
        >
          Copy
        </Button>
        <Button
          variant="danger"
          onClick={() =>
            void get(true).then(() =>
              setNote('A new key. Apps using the old one stop working until you update them.'),
            )
          }
        >
          New key
        </Button>
      </div>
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
  const lists = settings.data?.lists ?? {};
  const change = useChange();
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const [imported, setImported] = useState<string | null>(null);
  /** Lists every key's models again on the server: one request per key, so it's on request only (ADR-047). */
  const checkAll = async () => {
    setChecking(true);
    setProblem(null);
    try {
      for (const c of connections) await refreshLists(c.id);
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setChecking(false);
    }
  };
  /** Keys pasted as env lines or JSON: each joins as its own connection, and the server lists its models. */
  const importKeys = async () => {
    setProblem(null);
    setImported(null);
    let found: ReturnType<typeof parseKeyFile>;
    try {
      found = parseKeyFile(
        pasted,
        providers.map((p) => p.id),
      ).filter((k) => providers.some((p) => p.id === k.provider && isFree(p)));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      return;
    }
    if (found.length === 0) {
      setProblem('No keys for providers with free models were found there.');
      return;
    }
    const added = found.map((k) => ({
      connection: {
        id: crypto.randomUUID(),
        provider: k.provider,
        label: k.label ?? providers.find((p) => p.id === k.provider)?.name ?? k.provider,
        enabled: true,
        key_hint: keyHint(k.key),
      } satisfies Connection,
      key: k.key,
    }));
    try {
      await change(
        added.map((a) => ({ op: 'connect' as const, connection: a.connection })),
        { set: added.map((a) => ({ ref: a.connection.id, value: a.key })) },
      );
      setPasted('');
      setImported(`Imported ${added.length} key${added.length === 1 ? '' : 's'}.`);
    } catch (e) {
      setProblem(problemText(e));
    }
  };

  return (
    <Page title="Providers">
      {settings.isError && <Notice tone="error">{problemText(settings.error)}</Notice>}
      <Panel title="Your providers">
        {problem && <Notice tone="error">{problem}</Notice>}
        {connections.length > 0 && (
          <div>
            <Button variant="secondary" disabled={checking} onClick={() => void checkAll()}>
              {checking ? 'Checking…' : 'Check all'}
            </Button>
          </div>
        )}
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
                {...(lists[c.id] ? { list: lists[c.id] } : {})}
                {...(c.provider !== 'custom' ? { onAddKey: () => setConnecting(c.provider) } : {})}
              />
            ))}
          </ul>
        )}
      </Panel>
      <ApiKeyPanel />
      <Panel title="Import keys">
        <p className="cf-hint">
          Paste env lines (GROQ_API_KEY=…) or JSON ({'{'}"groq": "…"{'}'}, or a file from `codefree keys
          export`). Each key is stored encrypted, and the server lists its free models.
        </p>
        <div className="cf-field">
          <label htmlFor="keys-to-import">Keys to import</label>
          <textarea
            id="keys-to-import"
            className="cf-input"
            rows={4}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        {imported && <Notice>{imported}</Notice>}
        <div>
          <Button variant="secondary" disabled={!pasted.trim()} onClick={() => void importKeys()}>
            Import
          </Button>
        </div>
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
