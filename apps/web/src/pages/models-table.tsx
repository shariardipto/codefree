// SPDX-License-Identifier: Apache-2.0
// The Models page's parts (ADR-048, ADR-050; doc/07-clients.md, models): every free model of the connected providers
// with its availability for each key and its health, the strategy Auto ranks by, the month's free-token budget, and a
// page per model. The website's health comes from the devices' daily totals ("measured on your devices"); the desktop
// app adds each model's live health and a Test, from its own CLI, since the server never makes an AI call (R1).

import type { Connection, Settings } from '@codefree/sync';
import { Badge, Button, Card, Select, Table } from '@codefree/ui';
import { useEffect, useMemo, useState } from 'react';
import { useChange, useSettings, useUsage } from '../app/state.js';
import { Field, Notice, Page, Panel } from '../components/ui.js';
import { type CatalogProvider, FREE_LABEL, freeModels } from '../lib/catalog.js';
import { desktopBridge, type ModelHealth } from '../lib/desktop.js';
import { problemText, type UsageView } from '../lib/settings.js';
import { useCatalog } from './providers.js';

type Lists = Record<string, { models: string[]; error?: string; listed_at: number }>;
type Limits = NonNullable<NonNullable<CatalogProvider['free']>['limits']>;

export interface FreeRow {
  key: string;
  connection: Connection;
  provider?: CatalogProvider;
  model: string;
  kind?: 'model' | 'plan';
  size: string;
  context?: number;
  tools?: boolean;
  vision?: boolean;
  /** Available: in the provider's list for this key; not listed: the list leaves it out; unknown: no list yet. */
  availability: 'available' | 'not listed' | 'unknown';
  listedAt?: number;
  limits?: Limits;
  off: boolean;
}

/** Every free model of every enabled connection, with its facts from the catalog and its availability. */
export function freeRows(
  settings: Settings | undefined,
  catalogProviders: readonly CatalogProvider[],
  lists: Lists,
): FreeRow[] {
  const manual = settings?.routing?.mode === 'manual' ? settings.routing.manual : undefined;
  return (settings?.connections ?? [])
    .filter((c) => c.enabled)
    .flatMap((c) => {
      const provider = catalogProviders.find((p) => p.id === c.provider);
      const listed = lists[c.id];
      const ids = c.models ?? [
        ...new Set([...(provider?.models.map((m) => m.id) ?? []), ...(listed?.models ?? [])]),
      ];
      const own = c.provider === 'custom' || c.local === true || provider?.local === true;
      const free = own
        ? ids.map((id) => ({ id, kind: undefined }))
        : freeModels(provider, ids, c.paid_models ?? []);
      return free.map(({ id, kind }): FreeRow => {
        const facts = provider?.models.find((m) => m.id === id);
        const rule = provider?.free;
        return {
          key: `${c.id}/${id}`,
          connection: c,
          ...(provider ? { provider } : {}),
          model: id,
          ...(kind ? { kind } : {}),
          size: facts?.size ?? 'medium',
          ...(facts?.context_window ? { context: facts.context_window } : {}),
          ...(facts?.tools !== undefined ? { tools: facts.tools } : {}),
          ...(facts?.vision !== undefined ? { vision: facts.vision } : {}),
          availability:
            !listed || listed.error ? 'unknown' : listed.models.includes(id) ? 'available' : 'not listed',
          ...(listed ? { listedAt: listed.listed_at } : {}),
          ...(rule?.model_limits?.[id] || rule?.limits
            ? { limits: (rule?.model_limits?.[id] ?? rule?.limits) as Limits }
            : {}),
          off: manual ? !manual.some((e) => e.connection_id === c.id && e.model === id && e.on) : false,
        };
      });
    });
}

const SIZE_ORDER: Record<string, number> = { frontier: 0, large: 1, medium: 2, small: 3 };
const count = (n: number) => n.toLocaleString('en');
const limitsText = (l?: Limits) =>
  l
    ? [
        l.rpm && `${count(l.rpm)}/min`,
        l.rpd && `${count(l.rpd)}/day`,
        l.tpd && `${count(l.tpd)} tokens/day`,
        l.tokens_per_month && `${count(l.tokens_per_month)} tokens/month`,
      ]
        .filter(Boolean)
        .join(', ') || '—'
    : '—';

/** A model's health: live from the desktop app's CLI, else from the devices' daily totals. */
function healthOf(row: FreeRow, live: ModelHealth[] | undefined, usage: UsageView | undefined) {
  if (row.off) return { state: 'off' as const, detail: 'Turned off in Manual' };
  const here = live?.find((h) => h.connection === row.connection.id && h.model === row.model);
  if (here)
    return {
      state: here.state,
      detail:
        here.state === 'resting' && here.until
          ? `Resting until ${new Date(here.until).toLocaleTimeString()} (${here.reason})`
          : `${here.successes} ok, ${here.failures} failed`,
    };
  const u = usage?.by_model.find((m) => m.provider === row.connection.provider && m.model === row.model);
  if (!u || u.requests + (u.failures ?? 0) === 0)
    return { state: 'untested' as const, detail: 'No requests yet' };
  const rate = u.requests / (u.requests + (u.failures ?? 0));
  return {
    state: rate >= 0.9 ? ('healthy' as const) : ('failing' as const),
    detail: `${Math.round(rate * 100)}% of ${count(u.requests + (u.failures ?? 0))} requests, measured on your devices${u.latency_ms ? `, ${count(u.latency_ms)} ms` : ''}`,
  };
}

const TONE: Record<string, 'good' | 'warn' | 'bad' | undefined> = {
  healthy: 'good',
  resting: 'warn',
  failing: 'bad',
};

export function FreeModelsTable() {
  const settings = useSettings();
  const catalog = useCatalog();
  const usage = useUsage(30);
  const bridge = desktopBridge();
  const [live, setLive] = useState<ModelHealth[] | undefined>();
  const [tested, setTested] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState('');
  const [size, setSize] = useState('');
  useEffect(() => {
    if (!bridge?.health) return;
    void bridge.health().then((h) => setLive(h?.models));
  }, [bridge]);
  const rows = useMemo(
    () =>
      freeRows(
        settings.data?.settings,
        catalog.data?.catalog?.providers ?? [],
        settings.data?.lists ?? {},
      ).filter(
        (r) =>
          (!query || r.model.toLowerCase().includes(query.toLowerCase())) &&
          (!provider || r.connection.provider === provider) &&
          (!size || r.size === size),
      ),
    [settings.data, catalog.data, query, provider, size],
  );
  const providers = [...new Set((settings.data?.settings.connections ?? []).map((c) => c.provider))];
  const test = async (row: FreeRow) => {
    setTested((t) => ({ ...t, [row.key]: 'Testing…' }));
    const result = await bridge?.testModel?.(row.model, row.connection.id);
    setTested((t) => ({
      ...t,
      [row.key]: result?.ok
        ? `Answered in ${count(result.latency_ms ?? 0)} ms`
        : (result?.error ?? 'No answer'),
    }));
  };
  return (
    <Panel title="Free models">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Search free models" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Select
          label="Provider"
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          options={[{ value: '', label: 'All providers' }, ...providers.map((p) => ({ value: p, label: p }))]}
        />
        <Select
          label="Size"
          value={size}
          onChange={(e) => setSize(e.target.value)}
          options={[
            { value: '', label: 'All sizes' },
            ...['frontier', 'large', 'medium', 'small'].map((s) => ({ value: s, label: s })),
          ]}
        />
      </div>
      <p className="cf-hint">
        {bridge?.health
          ? 'Health is live from this computer.'
          : 'Health is measured on your devices and uploaded once a day.'}
      </p>
      <Table
        caption={`${rows.length} free models`}
        rows={rows}
        rowKey={(r) => r.key}
        initialSort={{ key: 'size', direction: 'ascending' }}
        columns={[
          {
            key: 'model',
            label: 'Model',
            render: (r) => (
              <a href={`/model?id=${encodeURIComponent(`${r.connection.id}/${r.model}`)}`}>
                <code>{r.model}</code>
              </a>
            ),
            sort: (r) => r.model,
          },
          {
            key: 'provider',
            label: 'Key',
            render: (r) => r.connection.label,
            sort: (r) => r.connection.label,
          },
          { key: 'size', label: 'Size', render: (r) => r.size, sort: (r) => SIZE_ORDER[r.size] ?? 2 },
          { key: 'kind', label: 'Free', render: (r) => (r.kind ? FREE_LABEL[r.kind] : 'Your server') },
          {
            key: 'context',
            label: 'Context',
            render: (r) => (r.context ? count(r.context) : '—'),
            sort: (r) => r.context ?? 0,
          },
          {
            key: 'caps',
            label: 'Tools · vision',
            render: (r) => `${r.tools ? 'tools' : '—'} · ${r.vision ? 'vision' : '—'}`,
          },
          {
            key: 'availability',
            label: 'Available',
            render: (r) =>
              r.availability === 'available' ? (
                <Badge tone="good">Available</Badge>
              ) : r.availability === 'not listed' ? (
                <Badge tone="warn">Not listed</Badge>
              ) : (
                <Badge>Not checked</Badge>
              ),
            sort: (r) => r.availability,
          },
          {
            key: 'health',
            label: 'Health',
            render: (r) => {
              const h = healthOf(r, live, usage.data);
              return (
                <span title={h.detail}>
                  <Badge {...(TONE[h.state] ? { tone: TONE[h.state] } : {})}>{h.state}</Badge>
                </span>
              );
            },
          },
          { key: 'limits', label: 'Free limits', render: (r) => limitsText(r.limits) },
          ...(bridge?.testModel
            ? [
                {
                  key: 'test',
                  label: 'Test',
                  render: (r: FreeRow) => (
                    <span className="flex items-center gap-2">
                      <Button onClick={() => void test(r)}>Test</Button>
                      {tested[r.key] && <span className="cf-hint">{tested[r.key]}</span>}
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />
    </Panel>
  );
}

const STRATEGIES = ['balanced', 'quality', 'speed', 'reliability'] as const;

/** The strategy Auto ranks by within each size class (ADR-050): a named one, or the user's own weights. */
export function StrategyPanel() {
  const settings = useSettings();
  const change = useChange();
  const current = settings.data?.settings.routing?.strategy ?? 'balanced';
  const [custom, setCustom] = useState(
    typeof current === 'object' ? current : { quality: 0.35, speed: 0.2, reliability: 0.3, headroom: 0.15 },
  );
  const [error, setError] = useState<string | null>(null);
  const save = async (strategy: NonNullable<NonNullable<Settings['routing']>['strategy']>) => {
    setError(null);
    try {
      await change([{ op: 'set_strategy', strategy }]);
    } catch (e) {
      setError(problemText(e));
    }
  };
  return (
    <Panel title="Strategy">
      <Select
        label="Auto ranks within each size class by"
        value={typeof current === 'string' ? current : 'custom'}
        onChange={(e) =>
          void (e.target.value === 'custom'
            ? save(custom)
            : save(e.target.value as (typeof STRATEGIES)[number]))
        }
        options={[
          ...STRATEGIES.map((s) => ({ value: s, label: s })),
          { value: 'custom', label: 'my own weights' },
        ]}
      />
      {typeof current === 'object' && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save(custom);
          }}
        >
          {(['quality', 'speed', 'reliability', 'headroom'] as const).map((w) => (
            <Field
              key={w}
              label={`Weight: ${w}`}
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={String(custom[w])}
              onChange={(e) =>
                setCustom({ ...custom, [w]: Math.min(1, Math.max(0, Number(e.target.value) || 0)) })
              }
            />
          ))}
          <Button type="submit">Save weights</Button>
        </form>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Panel>
  );
}

/** A month's free tokens: published monthly quotas, and daily ones times 30. */
export function monthlyBudget(rows: readonly FreeRow[]): { tokens: number; unknown: number } {
  let tokens = 0;
  let unknown = 0;
  const shared = new Set<string>();
  for (const r of rows) {
    const rule = r.provider?.free;
    const own = rule?.model_limits?.[r.model];
    const limits = own ?? rule?.limits;
    const monthly = limits?.tokens_per_month ?? (limits?.tpd ? limits.tpd * 30 : undefined);
    if (monthly === undefined) {
      unknown += 1;
      continue;
    }
    // A provider-wide quota counts once per key; a model's own quota counts for that model.
    if (!own) {
      if (shared.has(r.connection.id)) continue;
      shared.add(r.connection.id);
    }
    tokens += monthly;
  }
  return { tokens, unknown };
}

export function BudgetPanel() {
  const settings = useSettings();
  const catalog = useCatalog();
  const usage = useUsage(30);
  const rows = freeRows(
    settings.data?.settings,
    catalog.data?.catalog?.providers ?? [],
    settings.data?.lists ?? {},
  );
  const { tokens, unknown } = monthlyBudget(rows);
  const month = new Date().toISOString().slice(0, 7);
  const used = (usage.data?.days ?? [])
    .filter((d) => d.day.startsWith(month))
    .reduce((n, d) => n + d.input_tokens + d.output_tokens, 0);
  return (
    <Panel title="This month's free tokens">
      <p>
        About <strong>{count(tokens)}</strong> tokens a month from published free quotas, and{' '}
        <strong>{count(used)}</strong> used so far this month.
      </p>
      {unknown > 0 && (
        <p className="cf-hint">
          {unknown} free model{unknown === 1 ? " doesn't" : "s don't"} publish a token quota, so they aren't
          counted.
        </p>
      )}
    </Panel>
  );
}

/** One model, on one key: its facts, availability, health and limits. */
export function ModelDetailPage() {
  const settings = useSettings();
  const catalog = useCatalog();
  const usage = useUsage(30);
  const id = new URLSearchParams(location.search).get('id') ?? '';
  const row = freeRows(
    settings.data?.settings,
    catalog.data?.catalog?.providers ?? [],
    settings.data?.lists ?? {},
  ).find((r) => r.key === id);
  if (!row)
    return (
      <Page title="Model">
        <p>That model isn't one of your free models.</p>
      </Page>
    );
  const health = healthOf(row, undefined, usage.data);
  const note = row.provider?.free?.kind === 'plan' ? row.provider.free.billing_note : undefined;
  return (
    <Page title={row.model}>
      <Card title="About">
        <ul className="cf-list" aria-label="Facts">
          <li>Key: {row.connection.label}</li>
          <li>Free: {row.kind ? FREE_LABEL[row.kind] : 'your own server'}</li>
          <li>Size: {row.size}</li>
          <li>Context: {row.context ? count(row.context) : 'not listed'}</li>
          <li>
            Tools: {row.tools ? 'yes' : 'no'} · Vision: {row.vision ? 'yes' : 'no'}
          </li>
          <li>Free limits: {limitsText(row.limits)}</li>
          <li>
            Available:{' '}
            {row.availability === 'unknown'
              ? 'not checked yet'
              : `${row.availability}${row.listedAt ? `, listed ${new Date(row.listedAt).toLocaleString()}` : ''}`}
          </li>
          <li>
            Health: {health.state}. {health.detail}
          </li>
        </ul>
      </Card>
      {note && <Notice tone="warning">{note}</Notice>}
      {row.provider?.free?.note && <p className="cf-hint">{row.provider.free.note}</p>}
    </Page>
  );
}
