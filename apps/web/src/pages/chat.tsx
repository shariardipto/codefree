// SPDX-License-Identifier: Apache-2.0
// The desktop app's playground (ADR-040, ADR-050; doc/07-clients.md, desktop). It talks to the local gateway through
// the app: the page calls `/gateway/models` and `/gateway/chat/completions` on its own origin, and the desktop's main
// process forwards them with a token the CLI gave it. So the page holds no provider key and no gateway token, and
// every request goes from this computer straight to the provider. Settings, attachments and history stay here.
import { Button, Input, Select, Switch } from '@codefree/ui';
import { type ChangeEvent, type FormEvent, useEffect, useId, useState } from 'react';
import { Notice, Page, Panel } from '../components/ui.js';
import { Markdown } from '../lib/markdown.js';

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

interface Message {
  role: 'user' | 'assistant';
  content: string;
  /** Images sent with a user message, as downscaled data URLs. */
  images?: string[];
  /** An answer's route (the model that answered), time and tokens. */
  meta?: { route?: string; ms: number; tokens?: { input: number; output: number } };
  toolCalls?: string[];
}

export interface PlaygroundSettings {
  system: string;
  temperature: string;
  topP: string;
  maxTokens: string;
  stop: string;
  seed: string;
  json: boolean;
  tools: boolean;
}

const HISTORY = 'codefree.chat';
const SETTINGS = 'codefree.playground';
const DEFAULTS: PlaygroundSettings = {
  system: '',
  temperature: '',
  topP: '',
  maxTokens: '',
  stop: '',
  seed: '',
  json: false,
  tools: false,
};
/** Images are downscaled to fit this, in the app, before they're sent. */
const MAX_IMAGE_SIDE = 1024;
/** The example tool the "Tools" switch offers the model. */
const CLOCK_TOOL = {
  type: 'function',
  function: {
    name: 'get_current_time',
    description: 'The current date and time.',
    parameters: { type: 'object', properties: {} },
  },
};

function load<T>(key: string, fallback: T): T {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown;
    return saved === null ? fallback : (saved as T);
  } catch {
    return fallback;
  }
}

const loadHistory = () =>
  load<Message[]>(HISTORY, []).filter(
    (m) => typeof m?.content === 'string' && (m.role === 'user' || m.role === 'assistant'),
  );

/** The gateway's error, in words to show. */
async function problem(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  return body.error?.message ?? `The gateway answered ${res.status}.`;
}

/** The request body for the settings: only what's set is sent. */
export function requestBody(
  model: string,
  messages: readonly Message[],
  s: PlaygroundSettings,
): Record<string, unknown> {
  const number = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
  const wire = messages.map((m) =>
    m.images?.length
      ? {
          role: m.role,
          content: [
            { type: 'text', text: m.content },
            ...m.images.map((url): Part => ({ type: 'image_url', image_url: { url } })),
          ],
        }
      : { role: m.role, content: m.content },
  );
  return {
    model,
    messages: s.system.trim() ? [{ role: 'system', content: s.system.trim() }, ...wire] : wire,
    stream: true,
    stream_options: { include_usage: true },
    ...(number(s.temperature) !== undefined ? { temperature: number(s.temperature) } : {}),
    ...(number(s.topP) !== undefined ? { top_p: number(s.topP) } : {}),
    ...(number(s.maxTokens) !== undefined ? { max_tokens: number(s.maxTokens) } : {}),
    ...(number(s.seed) !== undefined ? { seed: number(s.seed) } : {}),
    ...(s.stop.trim()
      ? {
          stop: s.stop
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
        }
      : {}),
    ...(s.json ? { response_format: { type: 'json_object' } } : {}),
    ...(s.tools ? { tools: [CLOCK_TOOL] } : {}),
  };
}

/** An image, downscaled in the app to fit MAX_IMAGE_SIDE, as a JPEG data URL. */
async function downscale(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

export function ChatPage() {
  const [models, setModels] = useState<string[] | null>(null);
  const [model, setModel] = useState('');
  const [messages, setMessages] = useState<Message[]>(loadHistory);
  const [settings, setSettings] = useState<PlaygroundSettings>(() => ({
    ...DEFAULTS,
    ...load(SETTINGS, {}),
  }));
  const [draft, setDraft] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [files, setFiles] = useState<Array<{ name: string; text: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const set = (patch: Partial<PlaygroundSettings>) => setSettings((s) => ({ ...s, ...patch }));

  useEffect(() => {
    // Images aren't kept: the history holds text, so it stays small.
    localStorage.setItem(HISTORY, JSON.stringify(messages.slice(-200).map(({ images: _, ...m }) => m)));
  }, [messages]);
  useEffect(() => localStorage.setItem(SETTINGS, JSON.stringify(settings)), [settings]);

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
      // Auto and chains first (codefree/<name>): they are what you picked to use.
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

  async function attach(event: ChangeEvent<HTMLInputElement>) {
    for (const file of Array.from(event.target.files ?? [])) {
      if (file.type.startsWith('image/')) {
        const url = await downscale(file).catch(() => undefined);
        if (url) setImages((list) => [...list, url]);
      } else if (file.size <= 200_000) {
        const text = await file.text();
        setFiles((list) => [...list, { name: file.name, text }]);
      } else setError(`${file.name} is over 200 KB: attach a smaller text file.`);
    }
    event.target.value = '';
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const typed = draft.trim();
    if ((!typed && files.length === 0 && images.length === 0) || !model || busy) return;
    // Text files are inlined into the message, each in a fenced block with its name.
    const content = [typed, ...files.map((f) => `\`\`\`${f.name}\n${f.text}\n\`\`\``)]
      .filter(Boolean)
      .join('\n\n');
    const user: Message = { role: 'user', content, ...(images.length ? { images } : {}) };
    const next = [...messages, user];
    setMessages(next);
    setDraft('');
    setImages([]);
    setFiles([]);
    setBusy(true);
    setError(null);
    const started = performance.now();
    try {
      const res = await fetch('/gateway/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestBody(model, next, settings)),
      });
      if (!res.ok || !res.body) {
        // Refused: the message comes back to the draft, so the conversation holds only what was answered.
        setError(await problem(res));
        setMessages(messages);
        setDraft(typed);
        setImages(user.images ?? []);
        return;
      }
      const route = res.headers.get('x-codefree-route') ?? undefined;
      let text = '';
      let tokens: { input: number; output: number } | undefined;
      const calls: string[] = [];
      const show = () =>
        setMessages([
          ...next,
          {
            role: 'assistant',
            content: text,
            meta: {
              ...(route ? { route } : {}),
              ms: Math.round(performance.now() - started),
              ...(tokens ? { tokens } : {}),
            },
            ...(calls.length ? { toolCalls: calls } : {}),
          },
        ]);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const data = line.startsWith('data:') ? line.slice(5).trim() : '';
          if (!data || data === '[DONE]') continue;
          const chunk = JSON.parse(data) as {
            choices?: Array<{
              delta?: { content?: string; tool_calls?: Array<{ function?: { name?: string } }> };
            }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content) text += delta.content;
          for (const call of delta?.tool_calls ?? []) if (call.function?.name) calls.push(call.function.name);
          if (chunk.usage)
            tokens = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
          show();
        }
      }
      show();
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
      <Panel title="Settings">
        <div className="grid gap-3 sm:grid-cols-3">
          <Select
            label="Model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            options={(models ?? []).map((m) => ({
              value: m,
              label: m === 'codefree/coding' ? `${m} (your mode)` : m,
            }))}
          />
          <Input
            label="Temperature"
            inputMode="decimal"
            value={settings.temperature}
            onChange={(e) => set({ temperature: e.target.value })}
          />
          <Input
            label="Top-p"
            inputMode="decimal"
            value={settings.topP}
            onChange={(e) => set({ topP: e.target.value })}
          />
          <Input
            label="Max tokens"
            inputMode="numeric"
            value={settings.maxTokens}
            onChange={(e) => set({ maxTokens: e.target.value })}
          />
          <Input
            label="Stop sequences"
            hint="Separate them with commas."
            value={settings.stop}
            onChange={(e) => set({ stop: e.target.value })}
          />
          <Input
            label="Seed"
            inputMode="numeric"
            value={settings.seed}
            onChange={(e) => set({ seed: e.target.value })}
          />
        </div>
        <div className="cf-field">
          <label htmlFor={`${ids}-system`}>System prompt</label>
          <textarea
            id={`${ids}-system`}
            className="cf-input"
            rows={2}
            value={settings.system}
            onChange={(e) => set({ system: e.target.value })}
          />
        </div>
        <div className="flex flex-wrap gap-4">
          <Switch label="JSON mode" checked={settings.json} onChange={(json) => set({ json })} />
          <Switch label="Tools" checked={settings.tools} onChange={(tools) => set({ tools })} />
        </div>
      </Panel>
      <Panel title="Conversation">
        <ol className="flex flex-col gap-3" aria-label="Messages">
          {messages.map((m, i) => (
            <li key={i} className="cf-card">
              <p className="cf-hint">{m.role === 'user' ? 'You' : 'Model'}</p>
              {m.role === 'assistant' ? (
                <Markdown text={m.content} />
              ) : (
                <p className="whitespace-pre-wrap">{m.content}</p>
              )}
              {m.images?.map((src, j) => (
                <img key={j} src={src} alt={`Attached ${j + 1}`} className="mt-2 max-h-40 rounded" />
              ))}
              {m.toolCalls && <p className="cf-hint">Tool calls: {m.toolCalls.join(', ')}</p>}
              {m.meta && (
                <p className="cf-hint" data-testid="reply-meta">
                  {m.meta.route ?? 'unknown route'} · {m.meta.ms} ms
                  {m.meta.tokens ? ` · ${m.meta.tokens.input} in, ${m.meta.tokens.output} out` : ''}
                </p>
              )}
            </li>
          ))}
        </ol>
        <form className="flex flex-col gap-2" onSubmit={send}>
          <div className="cf-field">
            <label htmlFor={`${ids}-message`}>Message</label>
            <textarea
              id={`${ids}-message`}
              className="cf-input"
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </div>
          <div className="cf-field">
            <label htmlFor={`${ids}-attach`}>Attach images or text files</label>
            <input
              id={`${ids}-attach`}
              type="file"
              multiple
              accept="image/*,text/*,.md,.json,.ts,.py,.js"
              onChange={(e) => void attach(e)}
            />
          </div>
          {(images.length > 0 || files.length > 0) && (
            <p className="cf-hint">
              Attached: {images.length} image{images.length === 1 ? '' : 's'}
              {files.length ? `, ${files.map((f) => f.name).join(', ')}` : ''}
            </p>
          )}
          {(images.length > 0 || files.length > 0) && (
            <div>
              <Button
                onClick={() => {
                  setImages([]);
                  setFiles([]);
                }}
              >
                Remove attachments
              </Button>
            </div>
          )}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy || !model}>
              Send
            </Button>
            <Button onClick={() => setMessages([])} disabled={messages.length === 0}>
              Clear the conversation
            </Button>
          </div>
        </form>
      </Panel>
    </Page>
  );
}
