// SPDX-License-Identifier: Apache-2.0
// Playground compare (doc/07-clients.md, Playground): one prompt to two or three models at once, side by side, each
// answer with its own stats. Each lane keeps its own conversation, so follow-ups go to every model too. A compare
// is saved like a chat: in this browser only, encrypted with the vault key. Text only: images stay in Chat.
import type { ItemKeys } from '@codefree/sync';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui.js';
import { GATEWAY_SOURCE } from '../lib/gateway.js';
import {
  type CompareLane,
  MAX_LANES,
  runTurn,
  type SavedChat,
  type Settings,
  type Source,
  saveChat,
  type Turn,
  toRequest,
} from '../lib/playground.js';
import { TurnView } from './playground-turn.js';

interface Lane extends CompareLane {
  /** For React only. */
  key: string;
}

const SELECT =
  'rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900';

/** The first lanes: different connections where there are several, else different models of one. */
function firstLanes(sources: readonly Source[]): Lane[] {
  const pairs = sources.flatMap((s) => s.models.map((m) => ({ connectionId: s.id, model: m.id })));
  const byConnection = sources.flatMap((s) =>
    s.models[0] ? [{ connectionId: s.id, model: s.models[0].id }] : [],
  );
  const picks = byConnection.length >= 2 ? byConnection : pairs;
  return [0, 1].map((i) => ({
    key: crypto.randomUUID(),
    turns: [],
    ...(picks[Math.min(i, picks.length - 1)] ?? { connectionId: '', model: '' }),
  }));
}

export function ComparePanel({
  sources,
  settings,
  keys,
  opened,
  onSaved,
  onGatewayError,
}: {
  sources: readonly Source[];
  settings: Settings;
  keys: ItemKeys | null;
  /** A compare opened from the history. */
  opened: SavedChat | null;
  onSaved: () => void;
  /** A lane through the gateway failed: check the gateway again, so the page can say why. */
  onGatewayError: () => void;
}) {
  const [lanes, setLanes] = useState<Lane[]>(() => firstLanes(sources));
  const [live, setLive] = useState<Array<Turn | null>>([]);
  const [draft, setDraft] = useState('');
  const [chatId, setChatId] = useState<string>(() => crypto.randomUUID());
  const abort = useRef<AbortController | null>(null);
  const running = live.length > 0;

  useEffect(() => {
    if (!opened?.compare) return;
    setChatId(opened.id);
    setLanes(opened.compare.map((lane) => ({ ...lane, key: crypto.randomUUID() })));
    setLive([]);
  }, [opened]);

  // What each lane calls now: its connection and model, or the first ones if they went away.
  const resolved = lanes.map((lane) => {
    const source = sources.find((s) => s.id === lane.connectionId) ?? sources[0];
    const model = source?.models.some((m) => m.id === lane.model)
      ? lane.model
      : (source?.models[0]?.id ?? '');
    return { source, model };
  });
  const update = (i: number, change: Partial<Lane>) =>
    setLanes((current) => current.map((lane, j) => (j === i ? { ...lane, ...change } : lane)));

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim() || running || resolved.some((r) => !r.source || !r.model)) return;
    const asked = lanes.map((lane) => [...lane.turns, { role: 'user', text: draft } satisfies Turn]);
    setLanes((current) => current.map((lane, i) => ({ ...lane, turns: asked[i] ?? lane.turns })));
    setDraft('');
    const controller = new AbortController();
    abort.current = controller;
    setLive(lanes.map(() => ({ role: 'assistant', text: '' })));
    const answers = await Promise.all(
      resolved.map(({ source, model }, i) =>
        runTurn(
          (source as Source).endpoint,
          source?.secret,
          toRequest(model, settings, asked[i] ?? []),
          controller.signal,
          (text, reasoning) =>
            setLive((current) =>
              current.map((turn, j) =>
                j === i ? { role: 'assistant', text, ...(reasoning ? { reasoning } : {}) } : turn,
              ),
            ),
        ),
      ),
    );
    abort.current = null;
    setLive([]);
    const done: Lane[] = lanes.map((lane, i) => ({
      ...lane,
      connectionId: resolved[i]?.source?.id ?? lane.connectionId,
      model: resolved[i]?.model ?? lane.model,
      turns: [...(asked[i] ?? []), answers[i] as Turn],
    }));
    setLanes(done);
    if (
      !controller.signal.aborted &&
      resolved.some((r, i) => r.source?.id === GATEWAY_SOURCE && answers[i]?.error)
    )
      onGatewayError();
    if (!keys) return;
    const first = done[0] as Lane;
    await saveChat(keys, {
      id: chatId,
      createdAt: Date.now(),
      title: (first.turns.find((t) => t.role === 'user')?.text ?? 'Compare').slice(0, 60),
      connectionId: first.connectionId,
      model: first.model,
      settings,
      turns: first.turns,
      compare: done.map(({ connectionId, model, turns }) => ({ connectionId, model, turns })),
    });
    onSaved();
  };

  const fresh = () => {
    setChatId(crypto.randomUUID());
    setLanes((current) => current.map((lane) => ({ ...lane, key: crypto.randomUUID(), turns: [] })));
  };

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {lanes.map((lane, i) => {
          const { source, model } = resolved[i] ?? {};
          const n = i + 1;
          return (
            <section
              key={lane.key}
              aria-label={`Model ${n}`}
              className="flex min-w-0 flex-col gap-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800"
            >
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor={`cmp-${lane.key}-connection`} className="text-sm font-medium">
                    Connection
                  </label>
                  <select
                    id={`cmp-${lane.key}-connection`}
                    value={source?.id ?? ''}
                    disabled={running}
                    onChange={(e) => update(i, { connectionId: e.target.value, model: '' })}
                    className={SELECT}
                  >
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`cmp-${lane.key}-model`} className="text-sm font-medium">
                    Model
                  </label>
                  <select
                    id={`cmp-${lane.key}-model`}
                    value={model ?? ''}
                    disabled={running}
                    onChange={(e) => update(i, { model: e.target.value })}
                    className={SELECT}
                  >
                    {source?.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                </div>
                {lanes.length > 2 && !running && (
                  <Button
                    variant="ghost"
                    aria-label={`Remove model ${n}`}
                    onClick={() => setLanes((current) => current.filter((_, j) => j !== i))}
                  >
                    Remove
                  </Button>
                )}
              </div>
              <ol className="flex flex-col gap-3" aria-label="Answers" aria-live="polite">
                {lane.turns.map((turn, j) => (
                  <TurnView key={`${lane.key}-${j}`} turn={turn} />
                ))}
                {live[i] && <TurnView turn={live[i]} />}
              </ol>
            </section>
          );
        })}
      </div>

      <form className="flex flex-col gap-2" onSubmit={send}>
        <label htmlFor="cmp-message" className="text-sm font-medium">
          Message
        </label>
        <textarea
          id="cmp-message"
          rows={3}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className={SELECT}
        />
        <div className="flex flex-wrap gap-2">
          {running ? (
            <Button variant="danger" onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button type="submit" disabled={!draft.trim()}>
              Send to all
            </Button>
          )}
          {lanes.length < MAX_LANES && !running && (
            <Button
              variant="secondary"
              onClick={() =>
                setLanes((current) => [
                  ...current,
                  { key: crypto.randomUUID(), connectionId: '', model: '', turns: [] },
                ])
              }
            >
              Add a model
            </Button>
          )}
          <Button variant="ghost" onClick={fresh} disabled={running}>
            New compare
          </Button>
        </div>
      </form>
    </>
  );
}
