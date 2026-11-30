// SPDX-License-Identifier: Apache-2.0
// The Playground (doc/07-clients.md): pick a browser-enabled connection and model, set the system prompt and
// parameters, and chat. Answers stream in with Markdown, a Stop button, and timings and token counts. Copy the
// request as curl, JavaScript or Python. History stays in this browser. Images can be picked, pasted or dropped for
// models with image input (the catalog's vision fact); they show as data: URLs, which the CSP's img-src allows.
// Paired with the codefree gateway on this computer, every connection works too, through it (lib/gateway.ts).
import type { ProviderEndpoint } from '@codefree/adapters';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type DragEvent, type FormEvent, useCallback, useRef, useState } from 'react';
import { useApp, useItems } from '../app/state.js';
import { Button, Field, Notice, Page, Panel } from '../components/ui.js';
import { type CatalogProvider, worksInBrowser } from '../lib/catalog.js';
import { gatewayEndpoint, gatewayModels, loadPairing } from '../lib/gateway.js';
import { Markdown } from '../lib/markdown.js';
import {
  type Attachment,
  asCode,
  type CodeKind,
  deleteChat,
  endpointOf,
  IMAGE_TYPES,
  imageUrl,
  listChats,
  MAX_IMAGES,
  readImage,
  runTurn,
  type SavedChat,
  type Settings,
  saveChat,
  type Turn,
  toRequest,
} from '../lib/playground.js';
import { GatewayPanel } from './gateway-pairing.js';
import { useCatalog } from './providers.js';

/** Where a chat's calls go: one connection, called directly, or the paired local gateway. */
interface Source {
  id: string;
  label: string;
  models: ReadonlyArray<{ id: string; vision?: boolean }>;
  endpoint: ProviderEndpoint;
  secret?: string;
}
const GATEWAY = 'gateway';

const ms = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${Math.round(n)} ms`);
const num = (s: string) => (s.trim() === '' || Number.isNaN(Number(s)) ? undefined : Number(s));

function TurnView({ turn }: { turn: Turn }) {
  return (
    <li className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
      <p className="text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-400">
        {turn.role === 'user' ? 'You' : 'Model'}
      </p>
      {turn.reasoning && (
        <details className="text-sm text-zinc-600 dark:text-zinc-400">
          <summary>Thinking</summary>
          <p className="whitespace-pre-wrap">{turn.reasoning}</p>
        </details>
      )}
      {turn.images && turn.images.length > 0 && <Thumbnails images={turn.images} label="Images" />}
      {turn.role === 'user' ? (
        <p className="whitespace-pre-wrap">{turn.text}</p>
      ) : (
        <Markdown text={turn.text} />
      )}
      {turn.error && <Notice tone="error">{turn.error}</Notice>}
      {turn.stats && (
        <output className="block text-xs text-zinc-600 dark:text-zinc-400" aria-label="Answer stats">
          first token {ms(turn.stats.ttftMs)} · total {ms(turn.stats.totalMs)}
          {turn.stats.inputTokens !== undefined
            ? ` · ${turn.stats.inputTokens} in / ${turn.stats.outputTokens ?? 0} out tokens`
            : ''}
        </output>
      )}
    </li>
  );
}

function Thumbnails({
  images,
  label,
  onRemove,
}: {
  images: Attachment[];
  label: string;
  onRemove?: (index: number) => void;
}) {
  return (
    <ul className="flex flex-wrap gap-2" aria-label={label}>
      {images.map((image, i) => (
        <li key={`${image.name}-${i}`} className="flex flex-col items-center gap-1">
          <img
            src={imageUrl(image)}
            alt={image.name}
            className="h-20 w-20 rounded-md border border-zinc-200 object-cover dark:border-zinc-800"
          />
          {onRemove && (
            <Button variant="ghost" aria-label={`Remove ${image.name}`} onClick={() => onRemove(i)}>
              Remove
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function PlaygroundPage() {
  const app = useApp();
  const queryClient = useQueryClient();
  const items = useItems();
  const catalog = useCatalog();
  const providers = catalog.data?.catalog?.providers ?? [];
  const connections = items.data?.of('connection') ?? [];
  const credentials = items.data?.of('credential') ?? [];
  const providerOf = (id: string): CatalogProvider | undefined => providers.find((p) => p.id === id);
  const usable = connections
    .filter((c) => {
      const p = providerOf(c.data.provider);
      return p !== undefined && worksInBrowser(p);
    })
    .sort((a, b) => a.data.label.localeCompare(b.data.label));
  const blocked = connections.filter((c) => !usable.includes(c));

  const [connectionId, setConnectionId] = useState('');
  const [model, setModel] = useState('');
  const [settings, setSettings] = useState<Settings>({ system: '', stop: [] });
  const [temperature, setTemperature] = useState('');
  const [topP, setTopP] = useState('');
  const [maxTokens, setMaxTokens] = useState('');
  const [stop, setStop] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [images, setImages] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const [live, setLive] = useState<Turn | null>(null);
  const [code, setCode] = useState<{ kind: CodeKind; text: string } | null>(null);
  const [chatId, setChatId] = useState<string>(() => crypto.randomUUID());
  const abort = useRef<AbortController | null>(null);

  const pairingQuery = useQuery({
    queryKey: ['gateway-pairing', app.keys?.userId],
    queryFn: () => loadPairing(app.keys as NonNullable<typeof app.keys>),
    enabled: app.keys !== null,
  });
  const pairing = pairingQuery.data ?? null;
  const viaGateway = useQuery({
    queryKey: ['gateway-models', app.keys?.userId],
    queryFn: () => (pairing ? gatewayModels(pairing) : Promise.resolve([])),
    enabled: pairing !== null,
    retry: false,
  });
  const pairingChanged = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['gateway-pairing'] });
    void queryClient.invalidateQueries({ queryKey: ['gateway-models'] });
  }, [queryClient]);

  const sources: Source[] = [
    ...(pairing
      ? [
          {
            id: GATEWAY,
            label: 'Local gateway (every connection)',
            // The gateway knows which routes take images, and says so if none fits.
            models: (viaGateway.data ?? []).map((id) => ({ id, vision: true })),
            endpoint: gatewayEndpoint(pairing),
            secret: pairing.token,
          },
        ]
      : []),
    ...usable.map((c) => ({
      id: c.itemId,
      label: c.data.label,
      models: c.data.models,
      endpoint: endpointOf(providerOf(c.data.provider) as CatalogProvider, c.data.base_url),
      secret: credentials.find((k) => k.data.connection_id === c.itemId)?.data.secret,
    })),
  ];
  const source = sources.find((s) => s.id === connectionId) ?? sources[0];
  const modelId = source?.models.some((m) => m.id === model) ? model : (source?.models[0]?.id ?? '');
  // Images go only to models with image input (the catalog's vision fact).
  const seesImages = source?.models.find((m) => m.id === modelId)?.vision === true;
  const attach = async (files: readonly File[]) => {
    setAttachError(null);
    if (files.length === 0) return;
    if (!seesImages) {
      setAttachError(`${modelId} can't take images. Pick a model with image input.`);
      return;
    }
    if (images.length + files.length > MAX_IMAGES) {
      setAttachError(`Attach up to ${MAX_IMAGES} images at a time.`);
      return;
    }
    try {
      const read = await Promise.all(files.map((file) => readImage(file)));
      setImages((current) => [...current, ...read]);
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : String(error));
    }
  };
  const onDrop = (event: DragEvent) => {
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    void attach(files);
  };

  const endpoint = source?.endpoint;
  const current: Settings = {
    ...settings,
    ...(num(temperature) !== undefined ? { temperature: num(temperature) } : {}),
    ...(num(topP) !== undefined ? { topP: num(topP) } : {}),
    ...(num(maxTokens) !== undefined ? { maxTokens: num(maxTokens) } : {}),
    stop: stop
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };

  const history = useQuery({
    queryKey: ['playground-history', app.keys?.userId],
    queryFn: () => listChats(app.keys as NonNullable<typeof app.keys>),
    enabled: app.keys !== null,
  });

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!endpoint || !source || !modelId || (!draft.trim() && images.length === 0) || live) return;
    if (images.length > 0 && !seesImages) return;
    const asked: Turn[] = [...turns, { role: 'user', text: draft, ...(images.length ? { images } : {}) }];
    setTurns(asked);
    setDraft('');
    setImages([]);
    setAttachError(null);
    setCode(null);
    const controller = new AbortController();
    abort.current = controller;
    setLive({ role: 'assistant', text: '' });
    const answer = await runTurn(
      endpoint,
      source.secret,
      toRequest(modelId, current, asked),
      controller.signal,
      (text, reasoning) => setLive({ role: 'assistant', text, ...(reasoning ? { reasoning } : {}) }),
    );
    abort.current = null;
    setLive(null);
    // A failed call through the gateway: check it again, so the Model panel says why (stopped, or revoked).
    if (source.id === GATEWAY && answer.error && !controller.signal.aborted)
      void queryClient.invalidateQueries({ queryKey: ['gateway-models'] });
    const all = [...asked, answer];
    setTurns(all);
    if (app.keys) {
      const title = (all.find((t) => t.role === 'user')?.text ?? 'Chat').slice(0, 60);
      await saveChat(app.keys, {
        id: chatId,
        createdAt: Date.now(),
        title,
        connectionId: source.id,
        model: modelId,
        settings: current,
        turns: all,
      });
      void queryClient.invalidateQueries({ queryKey: ['playground-history'] });
    }
  };

  const showCode = async (kind: CodeKind) => {
    if (!endpoint || !modelId) return;
    const text = await asCode(
      kind,
      endpoint,
      toRequest(modelId, current, [...turns, { role: 'user', text: draft || 'Hello' }]),
    );
    setCode({ kind, text });
    await navigator.clipboard.writeText(text).catch(() => {});
  };

  const open = (chat: SavedChat) => {
    setChatId(chat.id);
    setConnectionId(chat.connectionId);
    setModel(chat.model);
    setSettings({ system: chat.settings.system, stop: [] });
    setTemperature(chat.settings.temperature?.toString() ?? '');
    setTopP(chat.settings.topP?.toString() ?? '');
    setMaxTokens(chat.settings.maxTokens?.toString() ?? '');
    setStop(chat.settings.stop.join(', '));
    setTurns(chat.turns);
  };

  const fresh = () => {
    setChatId(crypto.randomUUID());
    setTurns([]);
    setImages([]);
    setAttachError(null);
    setCode(null);
  };

  return (
    <Page title="Playground">
      <p className="text-sm text-zinc-700 dark:text-zinc-300">
        Requests go straight from this browser to the provider, or through the codefree gateway on this
        computer. Codefree's servers never see them.
      </p>
      {sources.length === 0 ? (
        <>
          <Notice>
            None of your connections can be called from a browser yet.{' '}
            <Link to="/providers" className="underline">
              Connect a provider that works in the browser
            </Link>
            , pair with the gateway on this computer, or use it through the CLI.
          </Notice>
          <GatewayPanel keys={app.keys} pairing={pairing} onChange={pairingChanged} />
        </>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
          <div className="flex flex-col gap-4">
            <Panel title="Model">
              <div className="flex flex-wrap gap-4">
                <div className="flex flex-col gap-1">
                  <label htmlFor="pg-connection" className="text-sm font-medium">
                    Connection
                  </label>
                  <select
                    id="pg-connection"
                    value={source?.id ?? ''}
                    onChange={(e) => setConnectionId(e.target.value)}
                    className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="pg-model" className="text-sm font-medium">
                    Model
                  </label>
                  <select
                    id="pg-model"
                    value={modelId}
                    onChange={(e) => setModel(e.target.value)}
                    className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    {source?.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {source?.id === GATEWAY && viaGateway.error && (
                <Notice tone="error">{viaGateway.error.message}</Notice>
              )}
              <div className="flex flex-col gap-1">
                <label htmlFor="pg-system" className="text-sm font-medium">
                  System prompt
                </label>
                <textarea
                  id="pg-system"
                  rows={2}
                  value={settings.system}
                  onChange={(e) => setSettings({ ...settings, system: e.target.value })}
                  className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field
                  label="Temperature"
                  inputMode="decimal"
                  value={temperature}
                  onChange={(e) => setTemperature(e.target.value)}
                />
                <Field
                  label="Top-p"
                  inputMode="decimal"
                  value={topP}
                  onChange={(e) => setTopP(e.target.value)}
                />
                <Field
                  label="Max tokens"
                  inputMode="numeric"
                  value={maxTokens}
                  onChange={(e) => setMaxTokens(e.target.value)}
                />
                <Field
                  label="Stop sequences"
                  value={stop}
                  onChange={(e) => setStop(e.target.value)}
                  hint="Comma-separated"
                />
              </div>
            </Panel>

            <ol className="flex flex-col gap-3" aria-label="Conversation" aria-live="polite">
              {turns.map((turn, i) => (
                <TurnView key={`${chatId}-${i}`} turn={turn} />
              ))}
              {live && <TurnView turn={live} />}
            </ol>

            <form
              className="flex flex-col gap-2"
              onSubmit={send}
              onDragOver={(event) => event.preventDefault()}
              onDrop={onDrop}
            >
              <label htmlFor="pg-message" className="text-sm font-medium">
                Message
              </label>
              <textarea
                id="pg-message"
                rows={3}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
                  if (files.length === 0) return;
                  e.preventDefault();
                  void attach(files);
                }}
                className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              />
              <input
                ref={picker}
                type="file"
                accept={IMAGE_TYPES.join(',')}
                multiple
                aria-label="Attach images"
                className="sr-only"
                onChange={(e) => {
                  void attach([...(e.target.files ?? [])]);
                  e.target.value = '';
                }}
              />
              {images.length > 0 && (
                <Thumbnails
                  images={images}
                  label="Attached images"
                  onRemove={(i) => setImages(images.filter((_, j) => j !== i))}
                />
              )}
              {attachError && <Notice tone="error">{attachError}</Notice>}
              {images.length > 0 && !seesImages && (
                <Notice tone="error">
                  {modelId} can't take images: remove them, or pick a model with image input.
                </Notice>
              )}
              <div className="flex flex-wrap gap-2">
                {live ? (
                  <Button variant="danger" onClick={() => abort.current?.abort()}>
                    Stop
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    disabled={(!draft.trim() && images.length === 0) || (images.length > 0 && !seesImages)}
                  >
                    Send
                  </Button>
                )}
                <Button
                  variant="secondary"
                  onClick={() => picker.current?.click()}
                  title={seesImages ? 'Pick, paste or drop images' : `${modelId} can't take images`}
                >
                  Attach image
                </Button>
                <Button variant="ghost" onClick={fresh}>
                  New chat
                </Button>
                {(['curl', 'javascript', 'python'] as const).map((kind) => (
                  <Button key={kind} variant="secondary" onClick={() => void showCode(kind)}>
                    Copy as {kind === 'curl' ? 'curl' : kind === 'javascript' ? 'JavaScript' : 'Python'}
                  </Button>
                ))}
              </div>
            </form>
            {code && (
              <figure
                aria-label="Request as code"
                className="overflow-x-auto rounded-md bg-zinc-100 dark:bg-zinc-800"
              >
                <figcaption className="px-3 pt-2 text-xs text-zinc-600 dark:text-zinc-400">
                  {code.kind} (copied). Set CODEFREE_API_KEY to your key first.
                </figcaption>
                <pre className="p-3 font-mono text-sm">{code.text}</pre>
              </figure>
            )}
          </div>

          <div className="flex flex-col gap-4">
            <GatewayPanel keys={app.keys} pairing={pairing} onChange={pairingChanged} />
            <Panel title="History">
              {history.data?.length ? (
                <ul className="flex flex-col gap-1" aria-label="Saved chats">
                  {history.data.map((chat) => (
                    <li key={chat.id} className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        className="truncate text-left text-sm underline"
                        onClick={() => open(chat)}
                      >
                        {chat.title}
                      </button>
                      <Button
                        variant="ghost"
                        aria-label={`Delete chat ${chat.title}`}
                        onClick={async () => {
                          await deleteChat(chat.id);
                          void queryClient.invalidateQueries({ queryKey: ['playground-history'] });
                        }}
                      >
                        Delete
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm">Chats are kept in this browser only, encrypted.</p>
              )}
            </Panel>
            {blocked.length > 0 && (
              <Panel title="Not in the browser">
                <p className="text-sm">
                  These providers don't allow calls from a web page. Use them through the CLI:
                </p>
                <ul className="list-disc pl-6 text-sm">
                  {blocked.map((c) => (
                    <li key={c.itemId}>{c.data.label}</li>
                  ))}
                </ul>
                <Link to="/setup" className="text-sm underline">
                  Use it through the CLI
                </Link>
              </Panel>
            )}
          </div>
        </div>
      )}
    </Page>
  );
}
