// SPDX-License-Identifier: Apache-2.0
// Inline completions (doc/07-clients.md, VS Code): fill in the middle at the cursor, through `codefree serve
// --stdio`'s `complete` (the CLI's gateway, /v1/completions). Off unless the user turns it on and picks a model that
// fills in the middle. A secret file never gets a completion: nothing of it is sent (isSecretFile). Typing is
// debounced, and only the latest request's answer is shown.
import { isSecretFile } from '@codefree/agent/safety';

/** How much text goes to the model around the cursor. */
export const BEFORE_CHARS = 6_000;
export const AFTER_CHARS = 2_000;
export const DEBOUNCE_MS = 250;

export type CompleteCall = (params: {
  model: string;
  prompt: string;
  suffix: string;
  maxTokens: number;
  stop: string[];
}) => Promise<{ text: string }>;

function wait(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    const timer = setTimeout(() => resolve(true), ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve(false);
      },
      { once: true },
    );
  });
}

/** The completion without the part that only repeats the text after the cursor. */
export function trimOverlap(text: string, suffix: string): string {
  for (let k = Math.min(text.length, suffix.length, 200); k > 0; k--)
    if (text.endsWith(suffix.slice(0, k))) return text.slice(0, text.length - k);
  return text;
}

export class InlineCompleter {
  private latest = 0;

  constructor(
    private readonly options: {
      call: CompleteCall;
      /** The setting: a profile or model that fills in the middle; empty means off. */
      model: () => string;
      debounceMs?: number;
    },
  ) {}

  /** The text to insert at `offset`, or undefined. */
  async complete(
    doc: { path: string; text: string; offset: number },
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const model = this.options.model().trim();
    if (!model || isSecretFile(doc.path)) return undefined;
    const ticket = ++this.latest;
    if (!(await wait(this.options.debounceMs ?? DEBOUNCE_MS, signal)) || ticket !== this.latest)
      return undefined;
    const prompt = doc.text.slice(Math.max(0, doc.offset - BEFORE_CHARS), doc.offset);
    const suffix = doc.text.slice(doc.offset, doc.offset + AFTER_CHARS);
    if (!prompt.trim()) return undefined;
    let text: string;
    try {
      ({ text } = await this.options.call({ model, prompt, suffix, maxTokens: 128, stop: ['\n\n\n'] }));
    } catch {
      return undefined; // a completion that fails shows nothing; the panel and the log say why the agent can't run
    }
    if (ticket !== this.latest || signal?.aborted) return undefined;
    const cut = trimOverlap(text, suffix);
    return cut.trim() ? cut : undefined;
  }
}
