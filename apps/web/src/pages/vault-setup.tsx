// SPDX-License-Identifier: Apache-2.0
// First sign-in: create the vault (doc/06-crypto.md, setup).
//  1. Pick a passphrase: at least 12 characters and strong enough. It can't be reset.
//  2. The browser makes the vault key and the recovery key, and wraps the vault key with both.
//  3. Save the recovery key: download it, or type back its last group.
//  4. Only then are the wraps uploaded.
import { type FormEvent, useEffect, useState } from 'react';
import { useApp } from '../app/state.js';
import { Button, Card, EncryptedBadge, Field, Notice } from '../components/ui.js';
import { measure, type Strength } from '../lib/strength.js';
import { type PendingVault, prepareVault } from '../lib/vault.js';

const LABELS = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'];

function downloadRecoveryKey(email: string, recoveryKey: string) {
  const text = `Codefree recovery key for ${email}\n\n${recoveryKey}\n\nKeep it somewhere safe and offline. With it, anyone who can sign in to your account can read your keys.\n`;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'codefree-recovery-key.txt';
  link.click();
  URL.revokeObjectURL(url);
}

export function VaultSetupPage() {
  const app = useApp();
  const account = app.boot?.account;
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [strength, setStrength] = useState<Strength | null>(null);
  const [pending, setPending] = useState<PendingVault | null>(null);
  const [saved, setSaved] = useState(false);
  const [typedBack, setTypedBack] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    if (!passphrase) {
      setStrength(null);
      return;
    }
    const inputs = account ? [account.email, account.email.split('@')[0] ?? '', account.name] : [];
    void measure(passphrase, inputs).then((s) => {
      if (current) setStrength(s);
    });
    return () => {
      current = false;
    };
  }, [passphrase, account]);

  if (!account) return null;

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!strength?.ok || passphrase !== confirm) return;
    setBusy(true);
    setError(null);
    try {
      setPending(await prepareVault(account.id, passphrase));
      setPassphrase('');
      setConfirm('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await app.vaultCreated(await pending.finish());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  if (pending) {
    const typedOk = typedBack.trim().toUpperCase() === pending.lastGroup;
    return (
      <Card title="Save your recovery key">
        <p className="text-sm">
          If you forget your passphrase, this key is the only way back in. Codefree can't reset either of
          them.
        </p>
        <output
          aria-label="Recovery key"
          className="block rounded-md bg-zinc-100 p-3 font-mono text-sm break-all select-all dark:bg-zinc-800"
        >
          {pending.recoveryKey}
        </output>
        <Button
          variant="secondary"
          onClick={() => {
            downloadRecoveryKey(account.email, pending.recoveryKey);
            setSaved(true);
          }}
        >
          Download recovery key
        </Button>
        <Field
          label="Or type its last group"
          autoComplete="off"
          spellCheck={false}
          value={typedBack}
          onChange={(e) => setTypedBack(e.target.value)}
          hint="The four characters after the last dash."
        />
        {error && <Notice tone="error">{error}</Notice>}
        <Button onClick={finish} disabled={busy || !(saved || typedOk)}>
          {busy ? 'Saving…' : "I've saved it: finish"}
        </Button>
      </Card>
    );
  }

  const mismatch = confirm.length > 0 && confirm !== passphrase;
  return (
    <Card title="Create your vault" footer={<EncryptedBadge />}>
      <p className="text-sm">
        Your provider keys are encrypted with a key that only your passphrase (or recovery key) unlocks. It is
        never sent to Codefree, so it can't be reset.
      </p>
      <form className="flex flex-col gap-4" onSubmit={create}>
        <Field
          label="Passphrase"
          type="password"
          autoComplete="new-password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          hint={strength ? `${LABELS[strength.score]}. ${strength.hint}` : 'A few unusual words work well.'}
        />
        <Field
          label="Confirm passphrase"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={mismatch ? "The passphrases don't match." : null}
        />
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" disabled={busy || !strength?.ok || passphrase !== confirm}>
          {busy ? 'Creating…' : 'Create vault'}
        </Button>
      </form>
    </Card>
  );
}
