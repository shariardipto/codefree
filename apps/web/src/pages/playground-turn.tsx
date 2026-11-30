// SPDX-License-Identifier: Apache-2.0
// One turn of a Playground chat or compare lane: the text (answers as Markdown), images, thinking, errors and stats.
import { Button, Notice } from '../components/ui.js';
import { Markdown } from '../lib/markdown.js';
import { type Attachment, imageUrl, type Turn } from '../lib/playground.js';

const ms = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${Math.round(n)} ms`);

export function TurnView({ turn }: { turn: Turn }) {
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

export function Thumbnails({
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
