// SPDX-License-Identifier: Apache-2.0
// The nightly provider probe (doc/04-gateway.md, catalog; Gate D1). With no key, it asks each cloud provider the one
// question any API answers: its model list, or for providers without one, an empty request. A provider passes when
// it answers like an API: a JSON reply that is a list (200), or an error a client caused (400-429). It fails on a
// missing page (404), a server error, an HTML page where the API should be, or no answer at all. A failure is tried
// once more before it counts. A provider that fails is disabled in that night's catalog until it passes again.
import type { ProbeTarget } from './probe.js';

export interface Liveness {
  ok: boolean;
  /** YYYY-MM-DD */
  checked: string;
  /** Why it failed, or what it answered. */
  detail?: string;
  /** While failing: the first night it failed. */
  since?: string;
}

export interface LivenessTarget extends ProbeTarget {
  discovery: { type: string };
  /** Embedding-only providers are asked on /embeddings. */
  embeddingsOnly?: boolean;
}

/** Statuses an API gives a client that didn't send a key or a body: it's there, and it's an API. */
const ALIVE = new Set([200, 400, 401, 403, 405, 415, 422, 429]);

async function ask(target: LivenessTarget, fetchFn: typeof fetch, timeoutMs: number) {
  const base = target.base_url.replace(/\/+$/, '');
  const listing = target.discovery.type === 'openai-models' || target.discovery.type === 'anthropic-models';
  const url = listing
    ? `${base}/models`
    : `${base}${target.embeddingsOnly ? '/embeddings' : '/chat/completions'}`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: listing ? 'GET' : 'POST',
      headers: {
        accept: 'application/json',
        ...(listing ? {} : { 'content-type': 'application/json' }),
        ...(target.protocol === 'anthropic-messages' ? { 'anthropic-version': '2023-06-01' } : {}),
      },
      ...(listing ? {} : { body: '{}' }),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    return { ok: false, detail: name === 'TimeoutError' ? 'no answer in time' : 'unreachable' };
  }
  const text = await res.text().catch(() => '');
  let json = false;
  try {
    JSON.parse(text);
    json = text.trim().length > 0;
  } catch {
    json = false;
  }
  if (!ALIVE.has(res.status)) return { ok: false, detail: `HTTP ${res.status} from ${url}` };
  if (!json) return { ok: false, detail: `HTTP ${res.status} from ${url}, but not JSON` };
  return { ok: true, detail: `HTTP ${res.status}` };
}

/**
 * Probes one provider. Undefined when it isn't probed (a local server, a URL with placeholders, or a protocol it
 * doesn't know), so the last result stands.
 */
export async function probeLiveness(
  target: LivenessTarget,
  fetchFn: typeof fetch,
  options: { today: string; timeoutMs?: number; retryAfterMs?: number },
): Promise<Liveness | undefined> {
  if (target.local || target.base_url.includes('{')) return undefined;
  if (!['openai-chat', 'openai-responses', 'anthropic-messages'].includes(target.protocol)) return undefined;
  const timeoutMs = options.timeoutMs ?? 15_000;
  let answer = await ask(target, fetchFn, timeoutMs);
  if (!answer.ok) {
    await new Promise((resolve) => setTimeout(resolve, options.retryAfterMs ?? 5_000));
    answer = await ask(target, fetchFn, timeoutMs);
  }
  return { ok: answer.ok, checked: options.today, detail: answer.detail };
}

/** Tonight's result over the last one: a failure keeps the night the failing began. */
export function nextLiveness(
  previous: Liveness | undefined,
  tonight: Liveness | undefined,
): Liveness | undefined {
  if (!tonight) return previous;
  if (tonight.ok)
    return { ok: true, checked: tonight.checked, ...(tonight.detail ? { detail: tonight.detail } : {}) };
  const since = previous && !previous.ok ? (previous.since ?? previous.checked) : tonight.checked;
  return { ...tonight, since };
}

/** Whether clients should treat the provider as disabled. */
export const isDisabled = (provider: { probe?: Liveness }) => provider.probe?.ok === false;
