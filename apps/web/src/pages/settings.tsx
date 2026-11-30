// SPDX-License-Identifier: Apache-2.0
// Settings (doc/07-clients.md, web app): the account and its linked sign-ins, the passphrase and recovery key,
// lock, theme, language, and deleting the account.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useApp } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { api } from '../lib/api.js';
import { desktopBridge } from '../lib/desktop.js';
import { rotateVaultKey } from '../lib/rotation.js';
import { measure, type Strength } from '../lib/strength.js';
import { setTheme, storedTheme, type Theme } from '../lib/theme.js';
import { changeVaultPassphrase, replaceRecoveryKey } from '../lib/vault.js';

interface Me {
  user: { email: string; name: string };
  providers: string[];
  quota: Record<'items' | 'bytes' | 'devices', { used: number; limit: number }>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function PassphrasePanel({ userId, inputs }: { userId: string; inputs: string[] }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [strength, setStrength] = useState<Strength | null>(null);
  const [status, setStatus] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    if (!next) setStrength(null);
    else void measure(next, inputs).then((s) => live && setStrength(s));
    return () => {
      live = false;
    };
  }, [next, inputs]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      await changeVaultPassphrase(userId, current, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      setStatus({ tone: 'info', text: 'Passphrase changed. Use the new one to unlock from now on.' });
    } catch (e) {
      setStatus({ tone: 'error', text: message(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Passphrase">
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field
          label="Current passphrase"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
        <Field
          label="New passphrase"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          hint={strength?.hint}
        />
        <Field
          label="Confirm new passphrase"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={confirm && confirm !== next ? "The passphrases don't match." : null}
        />
        {status && <Notice tone={status.tone}>{status.text}</Notice>}
        <Button
          type="submit"
          className="self-start"
          disabled={busy || !current || !strength?.ok || next !== confirm}
        >
          {busy ? 'Changing…' : 'Change passphrase'}
        </Button>
      </form>
    </Panel>
  );
}

function RecoveryPanel({ userId }: { userId: string }) {
  const [passphrase, setPassphrase] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setMade(await replaceRecoveryKey(userId, passphrase));
      setPassphrase('');
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Recovery key">
      {made ? (
        <>
          <Notice tone="warning">
            Save this new recovery key now: it won't be shown again, and the old one no longer works.
          </Notice>
          <output
            aria-label="New recovery key"
            className="block rounded-md bg-zinc-100 p-3 font-mono text-sm break-all dark:bg-zinc-800"
          >
            {made}
          </output>
          <Button variant="secondary" className="self-start" onClick={() => setMade(null)}>
            I've saved it
          </Button>
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <p className="text-sm">Lost your recovery key? Make a new one. The old one stops working.</p>
          <Field
            label="Passphrase"
            type="password"
            autoComplete="current-password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
          {error && <Notice tone="error">{error}</Notice>}
          <Button type="submit" className="self-start" disabled={busy || !passphrase}>
            {busy ? 'Making…' : 'Make a new recovery key'}
          </Button>
        </form>
      )}
    </Panel>
  );
}

function RotatePanel() {
  const app = useApp();
  const [passphrase, setPassphrase] = useState('');
  const [done, setDone] = useState<{ recoveryKey: string; items: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!app.keys) return;
    setBusy(true);
    setError(null);
    try {
      const rotated = await rotateVaultKey(app.keys, passphrase, app.deviceId);
      setPassphrase('');
      setDone({ recoveryKey: rotated.recoveryKey, items: rotated.items });
      await app.vaultCreated(rotated.key); // the account's vault moved to the new version
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Rotate vault key">
      {done ? (
        <>
          <Notice tone="warning">
            Re-encrypted {done.items} items under a new key. Save the new recovery key now: the old one no
            longer works. Your other devices ask for the passphrase again (`codefree unlock` on the CLI).
          </Notice>
          <output
            aria-label="Recovery key after rotation"
            className="block rounded-md bg-zinc-100 p-3 font-mono text-sm break-all dark:bg-zinc-800"
          >
            {done.recoveryKey}
          </output>
          <Button variant="secondary" className="self-start" onClick={() => setDone(null)}>
            I've saved the new recovery key
          </Button>
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <p className="text-sm">
            If a device that was unlocked is lost or stolen: make a new vault key and re-encrypt everything
            with it. Revoke the device first, and change the provider keys it could have read.
          </p>
          <Field
            label="Passphrase for rotation"
            type="password"
            autoComplete="current-password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            hint="It stays the same; the recovery key changes."
          />
          {error && <Notice tone="error">{error}</Notice>}
          <Button type="submit" variant="danger" className="self-start" disabled={busy || !passphrase}>
            {busy ? 'Rotating…' : 'Rotate vault key'}
          </Button>
        </form>
      )}
    </Panel>
  );
}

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
  const inputs = [account.email, account.email.split('@')[0] ?? '', account.name];

  return (
    <Page title="Settings">
      <Panel title="Account">
        <p>
          {account.name} · {account.email}
        </p>
        {desktop ? (
          <p className="text-sm">
            Signed in through the codefree CLI on this computer. Rotating the vault key, deleting the account
            and revoking devices need the web app.
          </p>
        ) : (
          <p className="text-sm">Signs in with: {me.data?.providers.join(', ') || '…'}</p>
        )}
        {me.data && (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Synced items: {me.data.quota.items.used} of {me.data.quota.items.limit} · devices:{' '}
            {me.data.quota.devices.used} of {me.data.quota.devices.limit}
          </p>
        )}
      </Panel>
      <PassphrasePanel userId={account.id} inputs={inputs} />
      <RecoveryPanel userId={account.id} />
      {!desktop && <RotatePanel />}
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
          <Button variant="secondary" onClick={() => void app.lock()}>
            Lock now
          </Button>
        </div>
      </Panel>
      {!desktop && <DeletePanel email={account.email} />}
    </Page>
  );
}
