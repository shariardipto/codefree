// SPDX-License-Identifier: Apache-2.0
// The nightly provider probe (doc/04-gateway.md, catalog; Gate D1). With no key, it asks each cloud provider the one
// question any API answers: its model list, or for providers without one (or that hide it without a key), an empty
// request to its chat or embeddings endpoint. A provider passes when it answers like an API:
//   - it asks for a key or says slow down (401, 403, 429), whatever the body;
//   - or it answers a request it can't serve with a JSON error (400, 405, 415, 422);
//   - or its model list is JSON (200 on GET), or it accepts the empty request (200 on POST).
// It fails on a missing page (404 everywhere), a redirect (the API moved), a server error, an HTML page where the API
// should be, or no answer at all. A failure is tried once more before it counts. A provider that fails is disabled in
// that night's catalog until it passes again.
export interface Liveness {
  ok: boolean;
  /** YYYY-MM-DD */
  checked: string;
  /** Why it failed, or what it answered. */
  detail?: string;
  /** While failing: the first night it failed. */
  since?: string;
}

export interface LivenessTarget {
  protocol: string;
  base_url: string;
  base_url_params?: string[];
  local?: boolean;
  auth: { type: string; name?: string };
  discovery: { type: string };
  /** Embedding-only providers are asked on /embeddings. */
  embeddingsOnly?: boolean;
}

/** Statuses that mean an API is there, whatever the body says. */
const CHALLENGES = new Set([401, 403, 429]);
/** Statuses an API uses for a request it can't serve: alive when the body is a JSON error. */
const REFUSALS = new Set([400, 405, 415, 422]);

type Answer = { ok: boolean; detail: string; missing?: boolean };

async function request(
  url: string,
  post: boolean,
  target: LivenessTarget,
  fetchFn: typeof fetch,
  timeoutMs: number,
) {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: post ? 'POST' : 'GET',
      headers: {
        accept: 'application/json',
        ...(post ? { 'content-type': 'application/json' } : {}),
        ...(target.protocol === 'anthropic-messages' ? { 'anthropic-version': '2023-06-01' } : {}),
      },
      ...(post ? { body: '{}' } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    return {
      ok: false,
      detail: name === 'TimeoutError' ? 'no answer in time' : 'unreachable',
    } satisfies Answer;
  }
  const text = await res.text().catch(() => '');
  let json = false;
  try {
    JSON.parse(text);
    json = text.trim().length > 0;
  } catch {
    json = false;
  }
  const status = res.status;
  if (status >= 300 && status < 400) {
    const moved = res.headers.get('location');
    return {
      ok: false,
      detail: `HTTP ${status} from ${url}${moved ? `: moved to ${moved}` : ''}`,
    } satisfies Answer;
  }
  if (CHALLENGES.has(status)) return { ok: true, detail: `HTTP ${status}` } satisfies Answer;
  if (status === 200 && (post || json)) return { ok: true, detail: 'HTTP 200' } satisfies Answer;
  if (REFUSALS.has(status) && json) return { ok: true, detail: `HTTP ${status}` } satisfies Answer;
  if (status === 404) return { ok: false, missing: true, detail: `HTTP 404 from ${url}` } satisfies Answer;
  return {
    ok: false,
    detail: `HTTP ${status} from ${url}${status === 200 || REFUSALS.has(status) ? ', but not JSON' : ''}`,
  } satisfies Answer;
}

async function ask(target: LivenessTarget, fetchFn: typeof fetch, timeoutMs: number): Promise<Answer> {
  const base = target.base_url.replace(/\/+$/, '');
  const endpoint = `${base}${target.embeddingsOnly ? '/embeddings' : '/chat/completions'}`;
  const listing = target.discovery.type === 'openai-models' || target.discovery.type === 'anthropic-models';
  if (!listing) return request(endpoint, true, target, fetchFn, timeoutMs);
  const models = await request(`${base}/models`, false, target, fetchFn, timeoutMs);
  if (!models.missing) return models;
  // Some APIs show no model list without a key: their chat endpoint still answers.
  const fallback = await request(endpoint, true, target, fetchFn, timeoutMs);
  return fallback.ok ? { ok: true, detail: `${fallback.detail} (no model list without a key)` } : fallback;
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
