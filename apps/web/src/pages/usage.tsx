// SPDX-License-Identifier: Apache-2.0
// Usage (doc/07-clients.md, dashboard; ADR-043, ADR-051): the tokens and requests your devices sent, by day, provider,
// model and tool, with success rate and speed, as each device uploads its totals once a day; and what's left where a
// provider says (a balance on your key), or the free-tier allowance the catalog lists. Nothing per request leaves
// your devices: in the desktop app, this computer's own analytics and request log come first (analytics.tsx).
import { BarChart, Table } from '@codefree/ui';
import { useState } from 'react';
import { useSettings, useUsage } from '../app/state.js';
import { Notice, Page, Panel } from '../components/ui.js';
import { problemText, type UsageView } from '../lib/settings.js';
import { DeviceAnalytics } from './analytics.js';
import { useCatalog } from './providers.js';

const number = (n: number) => n.toLocaleString('en');
/** The share of requests that succeeded. */
const percent = (ok: number, failed: number) =>
  ok + failed === 0 ? '—' : `${Math.round((ok / (ok + failed)) * 100)}%`;
const ms = (value: number | undefined) => (value === undefined ? '—' : `${number(value)} ms`);

/** Each provider's totals, from its models': averages weighted by successful requests. */
export function byProvider(models: UsageView['by_model']) {
  const out = new Map<
    string,
    {
      provider: string;
      requests: number;
      failures: number;
      input_tokens: number;
      output_tokens: number;
      latency_ms?: number;
    }
  >();
  const weight = new Map<string, number>();
  for (const m of models) {
    const p = out.get(m.provider) ?? {
      provider: m.provider,
      requests: 0,
      failures: 0,
      input_tokens: 0,
      output_tokens: 0,
    };
    p.requests += m.requests;
    p.failures += m.failures ?? 0;
    p.input_tokens += m.input_tokens;
    p.output_tokens += m.output_tokens;
    if (m.latency_ms !== undefined && m.requests > 0) {
      const w = weight.get(m.provider) ?? 0;
      p.latency_ms = Math.round(((p.latency_ms ?? 0) * w + m.latency_ms * m.requests) / (w + m.requests));
      weight.set(m.provider, w + m.requests);
    }
    out.set(m.provider, p);
  }
  return [...out.values()];
}

export function UsagePage() {
  const [days, setDays] = useState(30);
  const usage = useUsage(days);
  const settings = useSettings();
  const catalog = useCatalog();
  const data = usage.data;
  const total = data?.days.reduce(
    (t, d) => ({
      input: t.input + d.input_tokens,
      output: t.output + d.output_tokens,
      requests: t.requests + d.requests,
      failures: t.failures + (d.failures ?? 0),
    }),
    { input: 0, output: 0, requests: 0, failures: 0 },
  );
  const providers = byProvider(data?.by_model ?? []);
  const connected = [...new Set((settings.data?.settings.connections ?? []).map((c) => c.provider))];
  const allowances = connected.flatMap((id) => {
    const tier = catalog.data?.catalog?.providers.find((p) => p.id === id)?.free_tier;
    const parts = [
      typeof tier?.rpd === 'number' ? `${number(tier.rpd)} requests a day` : '',
      typeof tier?.tpd === 'number' ? `${number(tier.tpd)} tokens a day` : '',
    ].filter(Boolean);
    return parts.length > 0 ? [{ id, text: parts.join(', ') }] : [];
  });

  return (
    <Page title="Usage">
      <DeviceAnalytics />
      <h2 className="text-lg font-semibold">All your devices</h2>
      <div className="flex items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="usage-days">
          Period
          <select
            id="usage-days"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </label>
      </div>
      {usage.isError && <Notice tone="error">{problemText(usage.error)}</Notice>}
      <Panel title="Totals">
        {total && total.requests + total.input + total.output > 0 ? (
          <p>
            {number(total.requests)} requests, {percent(total.requests, total.failures)} succeeded,{' '}
            {number(total.input)} tokens in and {number(total.output)} out.
          </p>
        ) : (
          <p className="text-sm">
            Nothing yet. Your devices send their totals once a day, so today shows up by tomorrow at the
            latest.
          </p>
        )}
      </Panel>
      <Panel title="What's left">
        {data && data.balances.length > 0 && (
          <ul className="flex flex-col gap-1">
            {data.balances.map((b) => (
              <li key={b.provider}>
                {b.provider}: {number(b.remaining)} {b.unit.toUpperCase()} left (checked{' '}
                {b.checked.slice(0, 10)})
              </li>
            ))}
          </ul>
        )}
        {allowances.length > 0 && (
          <ul className="flex flex-col gap-1">
            {allowances.map((a) => (
              <li key={a.id}>
                {a.id} free tier: {a.text}
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Providers not listed here don't say what's left on a key.
        </p>
      </Panel>
      {data && data.days.length > 0 && (
        <Panel title="Per day">
          <div className="flex flex-wrap gap-6">
            <BarChart
              title="Requests per day"
              points={data.days.map((d) => ({ label: d.day.slice(5), value: d.requests }))}
            />
            <BarChart
              title="Tokens per day"
              points={data.days.map((d) => ({
                label: d.day.slice(5),
                value: d.input_tokens + d.output_tokens,
              }))}
            />
          </div>
        </Panel>
      )}
      {providers.length > 0 && (
        <Panel title="By provider">
          <Table
            caption="Each provider's requests, success rate and speed, as your devices measured them"
            rows={providers}
            rowKey={(p) => p.provider}
            initialSort={{ key: 'requests', direction: 'descending' }}
            columns={[
              { key: 'provider', label: 'Provider', render: (p) => p.provider, sort: (p) => p.provider },
              {
                key: 'requests',
                label: 'Requests',
                render: (p) => number(p.requests),
                sort: (p) => p.requests,
              },
              { key: 'success', label: 'Success rate', render: (p) => percent(p.requests, p.failures) },
              { key: 'latency', label: 'Latency', render: (p) => ms(p.latency_ms) },
              {
                key: 'in',
                label: 'Tokens in',
                render: (p) => number(p.input_tokens),
                sort: (p) => p.input_tokens,
              },
              {
                key: 'out',
                label: 'Tokens out',
                render: (p) => number(p.output_tokens),
                sort: (p) => p.output_tokens,
              },
            ]}
          />
        </Panel>
      )}
      {data && data.by_model.length > 0 && (
        <Panel title="By model">
          <Table
            caption="Each model's requests, success rate and speed, as your devices measured them"
            rows={data.by_model}
            rowKey={(m) => `${m.provider}/${m.model}`}
            initialSort={{ key: 'requests', direction: 'descending' }}
            columns={[
              {
                key: 'model',
                label: 'Model',
                render: (m) => `${m.provider}/${m.model}`,
                sort: (m) => m.model,
              },
              {
                key: 'requests',
                label: 'Requests',
                render: (m) => number(m.requests),
                sort: (m) => m.requests,
              },
              {
                key: 'success',
                label: 'Success rate',
                render: (m) => percent(m.requests, m.failures ?? 0),
                sort: (m) => m.requests / Math.max(1, m.requests + (m.failures ?? 0)),
              },
              {
                key: 'latency',
                label: 'Latency',
                render: (m) => ms(m.latency_ms),
                sort: (m) => m.latency_ms ?? Number.MAX_SAFE_INTEGER,
              },
              {
                key: 'ttft',
                label: 'First token',
                render: (m) => ms(m.ttft_ms),
                sort: (m) => m.ttft_ms ?? Number.MAX_SAFE_INTEGER,
              },
              {
                key: 'in',
                label: 'Tokens in',
                render: (m) => number(m.input_tokens),
                sort: (m) => m.input_tokens,
              },
              {
                key: 'out',
                label: 'Tokens out',
                render: (m) => number(m.output_tokens),
                sort: (m) => m.output_tokens,
              },
            ]}
          />
        </Panel>
      )}
      {data?.by_tool && data.by_tool.length > 0 && (
        <Panel title="By tool">
          <Table
            caption="Requests from each tool"
            rows={data.by_tool}
            rowKey={(t) => t.tool}
            columns={[
              { key: 'tool', label: 'Tool', render: (t) => t.tool, sort: (t) => t.tool },
              {
                key: 'requests',
                label: 'Requests',
                render: (t) => number(t.requests),
                sort: (t) => t.requests,
              },
              { key: 'success', label: 'Success rate', render: (t) => percent(t.requests, t.failures) },
            ]}
          />
        </Panel>
      )}
    </Page>
  );
}
