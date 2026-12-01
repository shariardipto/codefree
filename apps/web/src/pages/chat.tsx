// SPDX-License-Identifier: Apache-2.0
// The desktop app's chat (ADR-040; doc/07-clients.md, desktop). It talks to the local gateway through the app: the
// page calls `/gateway/models` and `/gateway/chat/completions` on its own origin, and the desktop's main process
// forwards them with a token the CLI gave it. So the page holds no provider key and no gateway token, and every
// request goes from this computer straight to the provider. The history stays on this computer.
import { type FormEvent, useEffect, useState } from 'react';
import { Button, Notice, Page, Panel } from '../components/ui.js';
import { Markdown } from '../lib/markdown.js';

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

const HISTORY = 'codefree.chat';

function loadHistory(): Message[] {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY) ?? '[]') as unknown;
    return Array.isArray(saved) ? (saved as Message[]).filter((m) => typeof m?.content === 'string') : [];
  } catch {
    return [];
  }
}

/** The gateway's error, in words to show. */
async function problem(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  return body.error?.message ?? `The gateway answered ${res.status}.`;
}

export function ChatPage() {
  const [models, setModels] = useState<string[] | null>(null);
  const [model, setModel] = useState('');
  const [messages, setMessages] = useState<Message[]>(loadHistory);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem(HISTORY, JSON.stringify(messages.slice(-200)));
  }, [messages]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const res = await fetch('/gateway/models');
      if (!live) return;
      if (!res.ok) {
        setError(await problem(res));
        setModels([]);
        return;
      }
      const ids = ((await res.json()) as { data?: Array<{ id: string }> }).data?.map((m) => m.id) ?? [];
      // Profiles first (codefree/<name>): they are what you picked to use.
      const sorted = [...ids].sort(
        (a, b) => Number(b.startsWith('codefree/')) - Number(a.startsWith('codefree/')),
      );
      setModels(sorted);
      setModel((current) => current || sorted[0] || '');
    })();
    return () => {
      live = false;
    };
  }, []);

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !model || busy) return;
    const next: Message[] = [...messages, { role: 'user', content: text }];
    setMessages(next);
    setDraft('');
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/gateway/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: next }),
      });
      if (!res.ok) {
        setError(await problem(res));
        return;
      }
      const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      setMessages([...next, { role: 'assistant', content: body.choices?.[0]?.message?.content ?? '' }]);
    } catch {
      setError("The gateway isn't running. Start it from the tray.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="Chat">
      {error && <Notice tone="error">{error}</Notice>}
      {models !== null && models.length === 0 && !error && (
        <Notice>No models yet: connect a provider and pick a model first.</Notice>
      )}
      <Panel title="Conversation">
        <ol className="flex flex-col gap-3" aria-label="Messages">
          {messages.map((m, i) => (
            <li
              key={i}
              className={
                m.role === 'user' ? 'self-end rounded-md bg-zinc-100 px-3 py-2 dark:bg-zinc-800' : ''
              }
            >
              <span className="sr-only">{m.role === 'user' ? 'You:' : 'Answer:'}</span>
              {m.role === 'assistant' ? <Markdown text={m.content} /> : m.content}
            </li>
          ))}
          {busy && <li role="status">Waiting for the answer…</li>}
        </ol>
        <form onSubmit={send} className="flex flex-col gap-2">
          <label className="text-sm font-medium" htmlFor="chat-model">
            Model
          </label>
          <select
            id="chat-model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            {(models ?? []).map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
          <label className="text-sm font-medium" htmlFor="chat-message">
            Message
          </label>
          <textarea
            id="chat-message"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !model || !draft.trim()}>
              Send
            </Button>
            <Button variant="secondary" onClick={() => setMessages([])} disabled={messages.length === 0}>
              New chat
            </Button>
          </div>
        </form>
      </Panel>
    </Page>
  );
}
