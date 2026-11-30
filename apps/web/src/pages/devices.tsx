// SPDX-License-Identifier: Apache-2.0
// Devices (doc/05-accounts-sync.md, device sessions): the list with revoke, approving a CLI sign-in code
// (`/device`, RFC 8628) and connecting an editor (`/connect/vscode`, PKCE). Only web sessions may do these.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Button, Card, Field, Notice, Page, Panel } from '../components/ui.js';
import { ApiError, api } from '../lib/api.js';
import { desktopBridge } from '../lib/desktop.js';

interface Device {
  id: string;
  kind: string;
  name: string;
  platform: string | null;
  created_at: number;
  last_seen_at: number;
  current: boolean;
}

const when = (ms: number) => new Date(ms).toLocaleString();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function DevicesPage() {
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => api<{ devices: Device[] }>('/api/v1/devices').then((r) => r.devices),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/v1/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['devices'] }),
  });

  return (
    <Page title="Devices">
      {desktopBridge() && (
        <Notice>The desktop app shows your devices. To revoke one, use the web app.</Notice>
      )}
      <p className="text-sm">
        To sign in a new CLI, run <code>codefree login</code> and enter its code on the{' '}
        <a className="underline" href="/device">
          approve page
        </a>
        .
      </p>
      <Panel title="Signed-in devices">
        {devices.isPending && <p role="status">Loading…</p>}
        {devices.error && <Notice tone="error">{message(devices.error)}</Notice>}
        <ul className="flex flex-col gap-2" aria-label="Signed-in devices">
          {devices.data?.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800"
            >
              <div>
                <p className="font-medium">
                  {d.name}{' '}
                  {d.current && (
                    <span className="text-sm text-zinc-600 dark:text-zinc-400">(this browser)</span>
                  )}
                </p>
                <p className="text-sm text-zinc-600 dark:text-zinc-400">
                  {d.kind}
                  {d.platform ? ` · ${d.platform}` : ''} · last seen {when(d.last_seen_at)}
                </p>
              </div>
              {!d.current && (
                <Button variant="danger" onClick={() => revoke.mutate(d.id)} disabled={revoke.isPending}>
                  Revoke {d.name}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {revoke.error && <Notice tone="error">{message(revoke.error)}</Notice>}
      </Panel>
    </Page>
  );
}

/** `/device`: approve or deny the code a CLI shows during `codefree login`. */
export function DeviceApprovePage() {
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get('user_code') ?? '');
  const [state, setState] = useState<'enter' | 'confirm' | 'approved' | 'denied'>('enter');
  const [error, setError] = useState<string | null>(null);
  const normalized = code.trim().toUpperCase();

  const check = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      await api(`/api/auth/device?user_code=${encodeURIComponent(normalized)}`);
      setState('confirm');
    } catch (e) {
      setError(e instanceof ApiError && e.status === 400 ? 'That code is wrong or has expired.' : message(e));
    }
  };
  const answer = async (approve: boolean) => {
    setError(null);
    try {
      await api(`/api/auth/device/${approve ? 'approve' : 'deny'}`, { body: { userCode: normalized } });
      setState(approve ? 'approved' : 'denied');
    } catch (e) {
      setError(message(e));
    }
  };

  if (state === 'approved')
    return (
      <Card title="CLI signed in">
        <p>Go back to the terminal: it's signed in now.</p>
      </Card>
    );
  if (state === 'denied')
    return (
      <Card title="Sign-in denied">
        <p>The CLI was not signed in.</p>
      </Card>
    );
  return (
    <Card title="Approve a CLI sign-in">
      {state === 'enter' ? (
        <form className="flex flex-col gap-4" onSubmit={check}>
          <Field
            label="Code from the terminal"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <Button type="submit" disabled={!normalized}>
            Continue
          </Button>
        </form>
      ) : (
        <>
          <p>
            A Codefree CLI wants to sign in to your account with the code <code>{normalized}</code>. Approve
            it only if you just ran <code>codefree login</code>.
          </p>
          <div className="flex gap-2">
            <Button onClick={() => void answer(true)}>Approve</Button>
            <Button variant="secondary" onClick={() => void answer(false)}>
              Deny
            </Button>
          </div>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Card>
  );
}

/** The editor's URI handler (doc/02-architecture.md, IDE connect). The extension id is codefree.codefree. */
export const EDITOR_CALLBACKS: Record<string, string> = {
  vscode: 'vscode://codefree.codefree/connect',
  'vscode-insiders': 'vscode-insiders://codefree.codefree/connect',
};

/** `/connect/vscode?state=…&challenge=…`: give an editor its own session. */
export function ConnectEditorPage() {
  const params = new URLSearchParams(location.search);
  const state = params.get('state') ?? '';
  const challenge = params.get('challenge') ?? '';
  const callback = EDITOR_CALLBACKS[params.get('editor') ?? 'vscode'] ?? EDITOR_CALLBACKS.vscode;
  const [result, setResult] = useState<{ code: string; link: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const valid = /^[A-Za-z0-9_-]{16,128}$/.test(state) && /^[A-Za-z0-9_-]{43}$/.test(challenge);

  const approve = async () => {
    setError(null);
    try {
      const { code } = await api<{ code: string }>('/api/v1/connect/start', { body: { state, challenge } });
      const link = `${callback}?${new URLSearchParams({ code, state })}`;
      setResult({ code, link });
    } catch (e) {
      setError(message(e));
    }
  };

  if (!valid)
    return (
      <Card title="Connect an editor">
        <Notice tone="error">
          This link is incomplete. Start again from the editor's "Sign in to Codefree" command.
        </Notice>
      </Card>
    );
  return (
    <Card title="Connect an editor">
      {result ? (
        <>
          <p>Open the editor to finish signing in. If it doesn't open, paste this code into it:</p>
          <output
            aria-label="Connect code"
            className="block rounded-md bg-zinc-100 p-3 font-mono text-lg dark:bg-zinc-800"
          >
            {result.code}
          </output>
          <a className="underline" href={result.link}>
            Open the editor
          </a>
        </>
      ) : (
        <>
          <p>
            An editor on this computer wants its own Codefree session. It can sync your keys, but it can't
            approve devices or delete your account.
          </p>
          <Button onClick={() => void approve()}>Connect the editor</Button>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Card>
  );
}
