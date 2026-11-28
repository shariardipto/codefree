// SPDX-License-Identifier: Apache-2.0
// Context-window arithmetic (doc/04-gateway.md: never route below the context a request needs).

/** Input sizes are estimates (tokenizers differ by up to ~20%), so this much room is added on top of them. */
export const INPUT_ESTIMATE_MARGIN = 0.2;

/** Tokens a route's context window must hold: the input with margin, plus the output budget, and at least `floor`. */
export function contextNeeded(inputTokens: number, maxOutputTokens: number, floor = 0): number {
  const need =
    Math.ceil(Math.max(0, inputTokens) * (1 + INPUT_ESTIMATE_MARGIN)) + Math.max(0, maxOutputTokens);
  return Math.max(floor, need);
}

/** Token counts as people write them: 8192, "32k", "128K", "1m", "1.5M", "200_000", "200,000". k = 1,000. */
export function parseTokenCount(value: string | number): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  const m = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(value.trim().replace(/[_,]/g, ''));
  if (!m) return undefined;
  const scale = m[2] === undefined ? 1 : m[2].toLowerCase() === 'k' ? 1_000 : 1_000_000;
  return Math.floor(Number(m[1]) * scale);
}
