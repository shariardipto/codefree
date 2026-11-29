// SPDX-License-Identifier: Apache-2.0
// The first page after unlock: where things stand, and the next step (UX rule 1: a first answer within minutes).
import { Link } from '@tanstack/react-router';
import { useApp, useItems } from '../app/state.js';
import { EncryptedBadge, Notice, Page, Panel } from '../components/ui.js';

export function HomePage() {
  const app = useApp();
  const items = useItems();
  const count = (kind: 'connection' | 'credential' | 'profile') => items.data?.of(kind).length ?? 0;
  const steps = [
    { done: count('connection') > 0, to: '/providers', text: 'Connect a provider and add its key' },
    { done: count('profile') > 0, to: '/profiles', text: 'Make a profile, like codefree/coding' },
    { done: false, to: '/setup', text: 'Set up a tool with the CLI' },
  ] as const;

  return (
    <Page title={`Welcome, ${app.boot?.account.name ?? ''}`}>
      <p>
        <EncryptedBadge />
      </p>
      {items.data && items.data.unreadable > 0 && (
        <Notice tone="warning">
          {items.data.unreadable} synced items use another vault key. Lock and unlock again to read them.
        </Notice>
      )}
      <Panel title="Get started">
        <ol className="flex list-decimal flex-col gap-2 pl-6">
          {steps.map((s) => (
            <li key={s.to}>
              <Link to={s.to} className="underline">
                {s.text}
              </Link>
              {s.done && <span className="ml-2 text-sm text-emerald-700 dark:text-emerald-400">done</span>}
            </li>
          ))}
        </ol>
      </Panel>
      <p className="text-sm text-zinc-700 dark:text-zinc-300">
        {items.data
          ? `${items.data.all.length} encrypted item${items.data.all.length === 1 ? '' : 's'} on this device.`
          : 'Reading this browser’s copy…'}
      </p>
    </Page>
  );
}
