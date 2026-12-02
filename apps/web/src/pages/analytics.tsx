// SPDX-License-Identifier: Apache-2.0
// This computer's analytics and request log, in the desktop app (ADR-050, ADR-051; doc/07-clients.md, analytics):
// calls, success rate, tokens, latency and first token p50 and p95 over 24 hours or 7, 30 or 90 days, by provider,
// model or tool, with charts; and the log with filters, and the switch that keeps prompts on this computer. All of it
// comes from the CLI's log through the bridge, and none of it leaves the computer.
import { BarChart, Select, Switch, Table } from '@codefree/ui';
import { useEffect, useState } from 'react';
import { Notice, Panel } from '../components/ui.js';
import {
  type DeviceAnalyticsView,
  type DeviceGroup,
  type DeviceLogRow,
  desktopBridge,
} from '../lib/desktop.js';

const number = (n: number) => n.toLocaleString('en');
const ms = (value: number | null) => (value === null ? '—' : `${number(value)} ms`);
const rate = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);

const RANGES = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
];

function GroupTable({ caption, rows }: { caption: string; rows: readonly DeviceGroup[] }) {
  return (
    <Table
      caption={caption}
      rows={rows}
      rowKey={(g) => g.key}
      initialSort={{ key: 'requests', direction: 'descending' }}
      columns={[
        { key: 'key', label: 'Name', render: (g) => g.key, sort: (g) => g.key },
        { key: 'requests', label: 'Calls', render: (g) => number(g.requests), sort: (g) => g.requests },
        {
          key: 'success',
          label: 'Success rate',
          render: (g) => rate(g.success_rate),
          sort: (g) => g.success_rate ?? -1,
        },
        {
          key: 'p50',
          label: 'Latency p50',
          render: (g) => ms(g.latency_p50),
          sort: (g) => g.latency_p50 ?? 0,
        },
        {
          key: 'p95',
          label: 'Latency p95',
          render: (g) => ms(g.latency_p95),
          sort: (g) => g.latency_p95 ?? 0,
        },
        {
          key: 'ttft',
          label: 'First token p50',
          render: (g) => ms(g.ttft_p50),
          sort: (g) => g.ttft_p50 ?? 0,
        },
        { key: 'in', label: 'Tokens in', render: (g) => number(g.input_tokens), sort: (g) => g.input_tokens },
        {
          key: 'out',
          label: 'Tokens out',
          render: (g) => number(g.output_tokens),
          sort: (g) => g.output_tokens,
        },
      ]}
    />
  );
}

/** Analytics and the request log from this computer; renders nothing outside the desktop app. */
export function DeviceAnalytics() {
  const bridge = desktopBridge();
  const [range, setRange] = useState('24h');
  const [by, setBy] = useState<'provider' | 'model' | 'tool'>('model');
  const [view, setView] = useState<DeviceAnalyticsView | null>(null);
  const [filter, setFilter] = useState({ provider: '', tool: '', status: '' });
  const [rows, setRows] = useState<DeviceLogRow[] | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!bridge?.analytics) return;
    bridge
      .analytics(range)
      .then((answer) =>
        answer.totals ? setView(answer as DeviceAnalyticsView) : setProblem('Sign in with the CLI.'),
      )
      .catch((error: unknown) => setProblem(String(error)));
  }, [bridge, range]);
  useEffect(() => {
    if (!bridge?.logs) return;
    bridge
      .logs({
        range,
        ...(filter.provider ? { provider: filter.provider } : {}),
        ...(filter.tool ? { tool: filter.tool } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      })
      .then((answer) => setRows(answer.rows ?? []))
      .catch((error: unknown) => setProblem(String(error)));
  }, [bridge, range, filter]);
  if (!bridge?.analytics) return null;

  const t = view?.totals;
  const groups = view
    ? by === 'provider'
      ? view.by_provider
      : by === 'tool'
        ? view.by_tool
        : view.by_model
    : [];
  const choices = (list: readonly DeviceGroup[] | undefined, all: string) => [
    { value: '', label: all },
    ...(list ?? []).map((g) => ({ value: g.key, label: g.key })),
  ];
  return (
    <>
      <Panel title="This computer">
        {problem && <Notice tone="error">{problem}</Notice>}
        <div className="flex flex-wrap items-end gap-3">
          <Select label="Range" value={range} options={RANGES} onChange={(e) => setRange(e.target.value)} />
          <Select
            label="Group by"
            value={by}
            options={[
              { value: 'provider', label: 'Provider' },
              { value: 'model', label: 'Model' },
              { value: 'tool', label: 'Tool' },
            ]}
            onChange={(e) => setBy(e.target.value as typeof by)}
          />
        </div>
        {t && (
          <p data-testid="device-totals">
            {number(t.requests)} calls, {rate(t.success_rate)} succeeded, {number(t.input_tokens)} tokens in
            and {number(t.output_tokens)} out. Latency p50 {ms(t.latency_p50)}, p95 {ms(t.latency_p95)}; first
            token p50 {ms(t.ttft_p50)}, p95 {ms(t.ttft_p95)}.
          </p>
        )}
        {view?.series.some((s) => s.requests > 0) && (
          <div className="flex flex-wrap gap-6">
            <BarChart
              title={range === '24h' ? 'Calls per hour' : 'Calls per day'}
              points={view.series.map((s) => ({ label: s.label, value: s.requests }))}
            />
            <BarChart
              title={range === '24h' ? 'Tokens per hour' : 'Tokens per day'}
              points={view.series.map((s) => ({ label: s.label, value: s.tokens }))}
            />
          </div>
        )}
        {groups.length > 0 && <GroupTable caption={`By ${by}, on this computer`} rows={groups} />}
        <p className="cf-hint">
          Each call to a provider counts, so a request that fell back counts once for each provider it tried.
        </p>
      </Panel>
      <Panel title="Request log">
        <div className="flex flex-wrap items-end gap-3">
          <Select
            label="Provider"
            value={filter.provider}
            options={choices(view?.by_provider, 'All providers')}
            onChange={(e) => setFilter({ ...filter, provider: e.target.value })}
          />
          <Select
            label="Tool"
            value={filter.tool}
            options={choices(view?.by_tool, 'All tools')}
            onChange={(e) => setFilter({ ...filter, tool: e.target.value })}
          />
          <Select
            label="Result"
            value={filter.status}
            options={[
              { value: '', label: 'All' },
              { value: 'ok', label: 'Succeeded' },
              { value: 'error', label: 'Failed' },
            ]}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}
          />
          <Switch
            label="Keep prompts on this computer"
            checked={view?.prompts === true}
            onChange={(on) =>
              void bridge.logPrompts?.(on).then(() => view && setView({ ...view, prompts: on }))
            }
          />
        </div>
        {rows && rows.length === 0 && <p>No requests match.</p>}
        {rows && rows.length > 0 && (
          <Table
            caption="Requests from this computer, newest first"
            rows={rows}
            rowKey={(r) => `${r.at}-${r.provider}-${r.model}-${r.latency_ms}`}
            columns={[
              { key: 'at', label: 'Time', render: (r) => r.at.slice(0, 19).replace('T', ' ') },
              { key: 'tool', label: 'Tool', render: (r) => r.tool ?? '—' },
              { key: 'model', label: 'Model', render: (r) => `${r.provider}/${r.model}` },
              {
                key: 'status',
                label: 'Result',
                render: (r) =>
                  r.error_kind
                    ? `${r.status ?? 'fell back'}: ${r.error_kind}${r.error ? ` (${r.error})` : ''}`
                    : 'ok',
              },
              { key: 'latency', label: 'Latency', render: (r) => ms(r.latency_ms) },
              { key: 'ttft', label: 'First token', render: (r) => ms(r.ttft_ms) },
              {
                key: 'tokens',
                label: 'Tokens',
                render: (r) => `${number(r.input_tokens ?? 0)} / ${number(r.output_tokens ?? 0)}`,
              },
              { key: 'route', label: 'Route', render: (r) => r.route ?? '—' },
              ...(rows.some((r) => r.prompt)
                ? [{ key: 'prompt', label: 'Prompt', render: (r: DeviceLogRow) => r.prompt ?? '' }]
                : []),
            ]}
          />
        )}
      </Panel>
    </>
  );
}
