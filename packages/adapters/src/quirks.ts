// SPDX-License-Identifier: Apache-2.0
// Named, static provider quirks referenced by manifests (`quirks: [...]`, doc/04-gateway.md).
// Each quirk is a small, testable rewrite of the built provider body. Add new ones here, never ad hoc.

export const QUIRKS = {
  /** Newer OpenAI models reject `max_tokens`; send `max_completion_tokens` instead. */
  max_completion_tokens: (b: Record<string, unknown>) => {
    if ('max_tokens' in b) {
      b.max_completion_tokens = b.max_tokens;
      delete b.max_tokens;
    }
  },
  /** Provider rejects `parallel_tool_calls`. */
  no_parallel_tool_calls: (b: Record<string, unknown>) => {
    delete b.parallel_tool_calls;
  },
  /** Provider rejects `stream_options` (usage then comes from the final chunk if at all). */
  no_stream_options: (b: Record<string, unknown>) => {
    delete b.stream_options;
  },
  /** Provider rejects `strict` on function tools. */
  no_strict_tools: (b: Record<string, unknown>) => {
    if (!Array.isArray(b.tools)) return;
    for (const t of b.tools as Array<Record<string, unknown>>) {
      delete t.strict;
      if (typeof t.function === 'object' && t.function !== null)
        delete (t.function as Record<string, unknown>).strict;
    }
  },
  /** Provider rejects `reasoning_effort`. */
  no_reasoning_effort: (b: Record<string, unknown>) => {
    delete b.reasoning_effort;
  },
  /** Provider rejects `seed`. */
  no_seed: (b: Record<string, unknown>) => {
    delete b.seed;
  },
  /** Responses-compatible provider without `store`/`include` support. */
  no_store: (b: Record<string, unknown>) => {
    delete b.store;
    delete b.include;
  },
} as const;

export type Quirk = keyof typeof QUIRKS;
export const QUIRK_NAMES = Object.keys(QUIRKS) as Quirk[];

export function isQuirk(name: string): name is Quirk {
  return Object.hasOwn(QUIRKS, name);
}

export function applyQuirks(
  body: Record<string, unknown>,
  quirks: readonly string[],
): Record<string, unknown> {
  for (const q of quirks) {
    if (!isQuirk(q)) throw new Error(`unknown provider quirk: ${q}`);
    QUIRKS[q](body);
  }
  return body;
}
