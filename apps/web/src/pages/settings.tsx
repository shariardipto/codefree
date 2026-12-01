// SPDX-License-Identifier: Apache-2.0
// Settings (doc/07-clients.md, dashboard): the account and its linked sign-ins, theme, language, and deleting the
// account. There is no passphrase, recovery key or lock since Phase 5 (ADR-041).
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApp } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { api } from '../lib/api.js';
import { desktopBridge } from '../lib/desktop.js';
import { setTheme, storedTheme, type Theme } from '../lib/theme.js';

interface Me {
  user: { email: string; name: string };
  providers: string[];
  quota: Record<'items' | 'bytes' | 'devices', { used: number; limit: number }>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function DeletePanel({ email }: { email: string }) {
  const app = useApp();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setError(null);
    try {
      await api('/api/v1/me', { method: 'DELETE', body: { confirm: typed.trim() } });
      await app.signOut();
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <Panel title="Delete account">
      <p className="text-sm">
        This deletes your account and everything synced with it from Codefree. Keys saved by the CLI on your
        machines stay there.
      </p>
      <Field
        label={`Type ${email} to confirm`}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoComplete="off"
      />
      {error && <Notice tone="error">{error}</Notice>}
      <Button
        variant="danger"
        className="self-start"
        disabled={typed.trim() !== email}
        onClick={() => void remove()}
      >
        Delete my account
      </Button>
    </Panel>
  );
}

export function SettingsPage() {
  const app = useApp();
  const account = app.boot?.account;
  // The desktop app uses the CLI's session, which can't read or change the account (doc/05, device sessions).
  const desktop = desktopBridge() !== null;
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/v1/me'), enabled: !desktop });
  const [theme, chooseTheme] = useState<Theme>(storedTheme);
  if (!account) return null;

  return (
    <Page title="Settings">
      <Panel title="Account">
        <p>
          {account.name} · {account.email}
        </p>
        {desktop ? (
          <p className="text-sm">
            Signed in through the codefree CLI on this computer. Deleting the account and revoking devices
            need the website.
          </p>
        ) : (
          <p className="text-sm">Signs in with: {me.data?.providers.join(', ') || '…'}</p>
        )}
        {me.data && (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Devices: {me.data.quota.devices.used} of {me.data.quota.devices.limit}
          </p>
        )}
      </Panel>
      <Panel title="This browser">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="theme" className="text-sm font-medium">
              Theme
            </label>
            <select
              id="theme"
              value={theme}
              onChange={(e) => {
                const value = e.target.value as Theme;
                chooseTheme(value);
                setTheme(value);
              }}
              className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="system">Same as the system</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="language" className="text-sm font-medium">
              Language
            </label>
            <select
              id="language"
              value="en"
              disabled
              className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="en">English (Bangla is coming)</option>
            </select>
          </div>
        </div>
      </Panel>
      {!desktop && <DeletePanel email={account.email} />}
    </Page>
  );
}
