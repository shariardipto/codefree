// SPDX-License-Identifier: Apache-2.0
// Unlock with the passphrase or the recovery key (doc/06-crypto.md, unlock). The vault record comes from the
// server; the key is unwrapped here and kept, non-extractable, until Lock.
import { type FormEvent, useState } from 'react';
import { useApp } from '../app/state.js';
import { Button, Card, EncryptedBadge, Field, Notice } from '../components/ui.js';
import { fetchVaultRecord, unlockVault, WrongSecretError } from '../lib/vault.js';

export function UnlockPage() {
  const app = useApp();
  const account = app.boot?.account;
  const [using, setUsing] = useState<'passphrase' | 'recovery'>('passphrase');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!account) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const record = await fetchVaultRecord();
      if (!record) throw new Error('This account has no vault yet. Reload the page to create one.');
      const key = await unlockVault(record, account.id, secret, using);
      setSecret('');
      app.unlocked(key);
    } catch (e) {
      setError(e instanceof WrongSecretError || e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Card
      title="Unlock your vault"
      footer={
        <div className="flex items-center justify-between gap-2">
          <EncryptedBadge />
          <Button variant="ghost" onClick={() => void app.signOut()}>
            Sign out
          </Button>
        </div>
      }
    >
      <p className="text-sm">Signed in as {account.email}.</p>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field
          label={using === 'passphrase' ? 'Passphrase' : 'Recovery key'}
          type={using === 'passphrase' ? 'password' : 'text'}
          autoComplete={using === 'passphrase' ? 'current-password' : 'off'}
          spellCheck={false}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          error={error}
        />
        <Button type="submit" disabled={busy || secret.length === 0}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </Button>
      </form>
      <Button
        variant="ghost"
        onClick={() => {
          setUsing(using === 'passphrase' ? 'recovery' : 'passphrase');
          setSecret('');
          setError(null);
        }}
      >
        {using === 'passphrase' ? 'Use the recovery key instead' : 'Use the passphrase instead'}
      </Button>
      {busy && <Notice>Checking… this takes a moment on purpose.</Notice>}
    </Card>
  );
}
