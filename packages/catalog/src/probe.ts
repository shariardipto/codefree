// SPDX-License-Identifier: Apache-2.0
// The nightly CORS probe (doc/04-gateway.md, the browser field; 15-open-questions.md, Q6). It sends the preflight a
// browser would send before a Playground request, with no key, and reads the answer. Nothing else is called.
import type { BrowserSupport } from './schema.js';

export interface ProbeTarget {
  protocol: string;
  base_url: string;
  base_url_params?: string[];
  local?: boolean;
  auth: { type: string; name?: string };
  browser?: { extra_headers?: Record<string, string> };
}

const PATHS: Record<string, string> = {
  'openai-chat': '/chat/completions',
  'openai-responses': '/responses',
  'anthropic-messages': '/messages',
};

/** Headers a browser request needs beyond the usual ones, by protocol. */
const PROTOCOL_HEADERS: Record<string, Record<string, string>> = {
  'anthropic-messages': { 'anthropic-dangerous-direct-browser-access': 'true' },
};

const list = (value: string | null) =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

/**
 * Probes one provider. Undefined when it can't be probed (a local server, a URL with placeholders, an unknown
 * protocol) or didn't answer, so the last known value stays.
 */
export async function probeCors(
  target: ProbeTarget,
  fetchFn: typeof fetch,
  options: { origin: string; today: string; timeoutMs?: number },
): Promise<BrowserSupport | undefined> {
  const path = PATHS[target.protocol];
  if (!path || target.local || target.base_url.includes('{')) return undefined;
  const extra = { ...PROTOCOL_HEADERS[target.protocol], ...target.browser?.extra_headers };
  const needed = new Set(['content-type', ...Object.keys(extra).map((h) => h.toLowerCase())]);
  if (target.auth.type === 'bearer') needed.add('authorization');
  if (target.auth.type === 'header' && target.auth.name) needed.add(target.auth.name.toLowerCase());
  if (target.protocol === 'anthropic-messages') needed.add('anthropic-version');
  const requested = [...needed].sort();

  let res: Response;
  try {
    res = await fetchFn(`${target.base_url}${path}`, {
      method: 'OPTIONS',
      headers: {
        origin: options.origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': requested.join(','),
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
  } catch {
    return undefined;
  }
  await res.body?.cancel();
  if (res.status >= 500) return undefined; // the provider is having a bad night, not a CORS answer

  const allowOrigin = res.headers.get('access-control-allow-origin');
  const allowHeaders = list(res.headers.get('access-control-allow-headers'));
  const allowMethods = list(res.headers.get('access-control-allow-methods'));
  const originOk = allowOrigin === '*' || allowOrigin === options.origin;
  // A `*` in allow-headers never covers Authorization (Fetch standard), so that one must be named.
  const headersOk = requested.every(
    (h) => allowHeaders.includes(h) || (allowHeaders.includes('*') && h !== 'authorization'),
  );
  const methodsOk = allowMethods.length === 0 || allowMethods.includes('post') || allowMethods.includes('*');
  const cors = res.status >= 200 && res.status < 300 && originOk && headersOk && methodsOk;
  return Object.keys(extra).length > 0
    ? { cors, extra_headers: extra, verified: options.today }
    : { cors, verified: options.today };
}
