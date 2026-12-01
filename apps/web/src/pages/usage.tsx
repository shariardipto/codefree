// SPDX-License-Identifier: Apache-2.0
// Usage (doc/07-clients.md, dashboard; ADR-043): the tokens and requests your devices sent, by day and by model, as
// each device uploads its totals once a day; and what's left where a provider says (a balance on your key), or the
// free-tier allowance the catalog lists. Nothing per request leaves your devices.
import { useState } from 'react';
import { useSettings, useUsage } from '../app/state.js';
import { Notice, Page, Panel } from '../components/ui.js';
import { problemText } from '../lib/settings.js';
import { useCatalog } from './providers.js';

const number = (n: number) => n.toLocaleString('en');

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
    }),
    { input: 0, output: 0, requests: 0 },
  );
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
            {number(total.requests)} requests, {number(total.input)} tokens in and {number(total.output)} out.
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
      {data && data.by_model.length > 0 && (
        <Panel title="By model">
          <table className="text-sm">
            <thead>
              <tr>
                <th className="pr-4 text-left">Model</th>
                <th className="pr-4 text-right">Requests</th>
                <th className="pr-4 text-right">Tokens in</th>
                <th className="text-right">Tokens out</th>
              </tr>
            </thead>
            <tbody>
              {data.by_model.map((m) => (
                <tr key={`${m.provider}/${m.model}`}>
                  <td className="pr-4">
                    {m.provider}/{m.model}
                  </td>
                  <td className="pr-4 text-right">{number(m.requests)}</td>
                  <td className="pr-4 text-right">{number(m.input_tokens)}</td>
                  <td className="text-right">{number(m.output_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
      {data && data.days.length > 0 && (
        <Panel title="By day">
          <table className="text-sm">
            <thead>
              <tr>
                <th className="pr-4 text-left">Day</th>
                <th className="pr-4 text-right">Requests</th>
                <th className="pr-4 text-right">Tokens in</th>
                <th className="text-right">Tokens out</th>
              </tr>
            </thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={d.day}>
                  <td className="pr-4">{d.day}</td>
                  <td className="pr-4 text-right">{number(d.requests)}</td>
                  <td className="pr-4 text-right">{number(d.input_tokens)}</td>
                  <td className="text-right">{number(d.output_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </Page>
  );
}
