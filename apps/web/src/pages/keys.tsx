// SPDX-License-Identifier: Apache-2.0
// Keys (doc/07-clients.md, web app): credentials shown only as hints. Add, replace (rotate) or remove one.
import { keyHint } from '@codefree/sync';
import { type FormEvent, useState } from 'react';
import { useApp, useItems } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { removeItem, saveItem } from '../lib/items.js';

function KeyForm({
  label,
  submit,
  onCancel,
}: {
  label: string;
  submit: (secret: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!secret) return;
    setBusy(true);
    await submit(secret);
    setSecret('');
    setBusy(false);
  };
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={onSubmit}>
      <Field
        label={label}
        type="password"
        autoComplete="off"
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      <Button type="submit" disabled={busy || !secret}>
        Save key
      </Button>
      {onCancel && (
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </form>
  );
}

export function KeysPage() {
  const app = useApp();
  const items = useItems();
  const [replacing, setReplacing] = useState<string | null>(null);
  const connections = items.data?.of('connection') ?? [];
  const credentials = items.data?.of('credential') ?? [];
  const keyless = connections.filter((c) => !credentials.some((k) => k.data.connection_id === c.itemId));
  const [target, setTarget] = useState('');

  const write = async (connectionId: string, secret: string, itemId?: string) => {
    if (!app.keys) return;
    await saveItem(
      app.keys,
      app.deviceId,
      'credential',
      { connection_id: connectionId, secret, hint: keyHint(secret) },
      itemId,
    );
    app.changed();
  };

  return (
    <Page title="Keys">
      <Notice>
        Keys are encrypted on this device before they're synced. Only their last four characters show here.
      </Notice>
      <Panel title="Your keys">
        {credentials.length === 0 ? (
          <p className="text-sm">No keys yet.</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Your keys">
            {credentials.map((cred) => {
              const conn = connections.find((c) => c.itemId === cred.data.connection_id);
              return (
                <li
                  key={cred.itemId}
                  className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p>
                      <span className="font-medium">{conn?.data.label ?? 'Removed connection'}</span>{' '}
                      <code>{cred.data.hint}</code>{' '}
                      <span className="text-sm text-zinc-600 dark:text-zinc-400">
                        changed {new Date(cred.updatedAt).toLocaleDateString()}
                      </span>
                    </p>
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={() => setReplacing(cred.itemId)}>
                        Replace
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={async () => {
                          await removeItem(app.deviceId, cred.itemId);
                          app.changed();
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                  {replacing === cred.itemId && (
                    <KeyForm
                      label={`New key for ${conn?.data.label ?? 'this connection'}`}
                      onCancel={() => setReplacing(null)}
                      submit={async (secret) => {
                        await write(cred.data.connection_id, secret, cred.itemId);
                        setReplacing(null);
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      {keyless.length > 0 && (
        <Panel title="Add a key">
          <div className="flex flex-col gap-1">
            <label htmlFor="key-connection" className="text-sm font-medium">
              Connection
            </label>
            <select
              id="key-connection"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="">Choose…</option>
              {keyless.map((c) => (
                <option key={c.itemId} value={c.itemId}>
                  {c.data.label}
                </option>
              ))}
            </select>
          </div>
          {target && (
            <KeyForm label="API key" submit={(secret) => write(target, secret).then(() => setTarget(''))} />
          )}
        </Panel>
      )}
    </Page>
  );
}
