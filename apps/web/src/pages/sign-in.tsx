// SPDX-License-Identifier: Apache-2.0
// Sign in with Google or GitHub (R8). Providers send failures back as ?error=<code>. In the desktop app, sign-in
// goes through the codefree CLI instead (lib/desktop.ts): the CLI shows a code, the browser approves it, and the app
// uses the CLI's session.
import { useEffect, useState } from 'react';
import { Button, Card, Notice } from '../components/ui.js';
import { type DesktopBridge, desktopBridge, SIGN_IN_POLL_MS } from '../lib/desktop.js';
import { type SignInProvider, signIn } from '../lib/session.js';

function DesktopSignIn({ bridge }: { bridge: DesktopBridge }) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ url: string; code: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Waits for the CLI to finish signing in: asks the app, which checks the CLI on this computer.
  useEffect(() => {
    if (!pending) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const status = await bridge.status().catch(() => null);
      if (stopped) return;
      if (status?.signedIn) location.reload();
      else timer = setTimeout(() => void check(), SIGN_IN_POLL_MS);
    };
    timer = setTimeout(() => void check(), SIGN_IN_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [bridge, pending]);

  const start = async () => {
    setBusy(true);
    setError(null);
    const answer = await bridge.signIn().catch((e: unknown) => ({ error: String(e) }));
    setBusy(false);
    if ('signedIn' in answer) location.reload();
    else if ('error' in answer) setError(answer.error);
    else setPending(answer);
  };

  return (
    <Card title="Sign in to Codefree">
      <p className="text-sm">The desktop app signs in through the codefree CLI on this computer.</p>
      {error && <Notice tone="error">{error}</Notice>}
      {pending ? (
        <>
          <p className="text-sm">
            Confirm the code <strong className="font-mono">{pending.code}</strong> in your browser. This page
            goes on by itself once you have.
          </p>
          <a className="text-sm underline" href={pending.url} target="_blank" rel="noreferrer">
            Open the sign-in page again
          </a>
        </>
      ) : (
        <Button onClick={() => void start()} disabled={busy}>
          {busy ? 'Starting…' : 'Sign in with the CLI'}
        </Button>
      )}
    </Card>
  );
}

const FAILURES: Record<string, string> = {
  access_denied: 'Sign-in was cancelled.',
  signup_limit: 'Too many new accounts from this network today. Try again tomorrow.',
};

export function SignInPage() {
  const bridge = desktopBridge();
  return bridge ? <DesktopSignIn bridge={bridge} /> : <WebSignIn />;
}

function WebSignIn() {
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
          Your provider keys are stored encrypted, and only your own apps get them back. Your prompts and
          answers never reach Codefree. The CLI works without an account.{' '}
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
