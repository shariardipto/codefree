// SPDX-License-Identifier: Apache-2.0
// Sign in with Google or GitHub (R8). Providers send failures back as ?error=<code>.
import { useState } from 'react';
import { Button, Card, Notice } from '../components/ui.js';
import { type SignInProvider, signIn } from '../lib/session.js';

const FAILURES: Record<string, string> = {
  access_denied: 'Sign-in was cancelled.',
  signup_limit: 'Too many new accounts from this network today. Try again tomorrow.',
};

export function SignInPage() {
  const [busy, setBusy] = useState<SignInProvider | null>(null);
  const [error, setError] = useState<string | null>(() => {
    const code = new URLSearchParams(location.search).get('error');
    return code ? (FAILURES[code] ?? `Sign-in failed (${code}). Try again.`) : null;
  });

  const start = async (provider: SignInProvider) => {
    setBusy(provider);
    setError(null);
    try {
      await signIn(provider);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  };

  return (
    <Card
      title="Sign in to Codefree"
      footer={
        <p className="text-zinc-600 dark:text-zinc-400">
          Your provider keys are encrypted on your device; Codefree never sees them. The CLI works without an
          account.{' '}
          <a className="underline" href="/privacy">
            Privacy
          </a>{' '}
          ·{' '}
          <a className="underline" href="/terms">
            Terms
          </a>
        </p>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <Button onClick={() => start('google')} disabled={busy !== null}>
        {busy === 'google' ? 'Opening Google…' : 'Continue with Google'}
      </Button>
      <Button variant="secondary" onClick={() => start('github')} disabled={busy !== null}>
        {busy === 'github' ? 'Opening GitHub…' : 'Continue with GitHub'}
      </Button>
    </Card>
  );
}
