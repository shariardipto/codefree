// SPDX-License-Identifier: Apache-2.0
// The dashboard (doc/07-clients.md, dashboard; ADR-040): the five steps and where you are in them, and a summary of
// your providers, the model in use, and the last week's usage.
import { Link } from '@tanstack/react-router';
import { useApp, useSettings, useUsage } from '../app/state.js';
import { Notice, Page, Panel } from '../components/ui.js';

export function HomePage() {
  const app = useApp();
  const settings = useSettings();
  const usage = useUsage(7);
  const doc = settings.data?.settings;
  const hints = new Set(settings.data?.keys.map((k) => k.ref));
  const connections = doc?.connections ?? [];
  const preferred = doc?.preferences.default_profile;
  const profile = doc?.profiles.find((p) => p.name === preferred) ?? doc?.profiles[0];
  const model = profile?.models[0]?.model;
  const week = usage.data?.days.reduce((t, d) => t + d.input_tokens + d.output_tokens, 0) ?? 0;
  const steps = [
    { to: '/providers', text: 'Pick a provider', done: connections.length > 0 },
    { to: '/providers', text: 'Paste your key', done: connections.some((c) => hints.has(c.id)) },
    { to: '/models', text: 'Pick a model', done: model !== undefined },
    { to: '/tools', text: 'Use it in your apps and tools', done: false },
  ] as const;

  return (
    <Page title={`Welcome, ${app.boot?.account.name ?? ''}`}>
      {settings.isError && (
        <Notice tone="error">Your settings couldn't be read. Try again in a moment.</Notice>
      )}
      <Panel title="Get started">
        <ol className="flex list-decimal flex-col gap-2 pl-6">
          <li>
            Sign in <span className="ml-2 text-sm text-emerald-700 dark:text-emerald-400">done</span>
          </li>
          {steps.map((s) => (
            <li key={s.text}>
              <Link to={s.to} className="underline">
                {s.text}
              </Link>
              {s.done && <span className="ml-2 text-sm text-emerald-700 dark:text-emerald-400">done</span>}
            </li>
          ))}
        </ol>
      </Panel>
      <Panel title="Summary">
        <ul className="flex flex-col gap-1 text-sm">
          <li>
            {connections.length} provider{connections.length === 1 ? '' : 's'} connected (
            {connections.filter((c) => c.enabled).length} on)
          </li>
          <li>{model ? `Model in use: ${model} (codefree/${profile?.name})` : 'No model picked yet'}</li>
          <li>
            Last 7 days: {week.toLocaleString('en')} tokens.{' '}
            <Link to="/usage" className="underline">
              Usage
            </Link>
          </li>
        </ul>
      </Panel>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Your prompts and replies go from your devices straight to the provider; Codefree keeps your settings
        and, encrypted, your keys.{' '}
        <a className="underline" href="/download/">
          Get the apps
        </a>
        .
      </p>
    </Page>
  );
}
