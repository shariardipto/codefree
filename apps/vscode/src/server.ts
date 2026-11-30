// SPDX-License-Identifier: Apache-2.0
// Which Codefree API the editor signs in to (doc/09-hosting.md, discovery; R10): the codefree.server setting, else
// the address in the published discovery file, else the built-in default.
import { DEFAULT_API_URL, DISCOVERY_URL, parseEndpoints } from '@codefree/shared';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export async function resolveServer(
  setting: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const configured = setting?.trim();
  if (configured) {
    const url = new URL(configured);
    // A self-hosted API on this machine may be plain HTTP; anything else must be HTTPS.
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
      throw new Error(`codefree.server must be an https:// address, not ${configured}.`);
    return url.origin;
  }
  try {
    const res = await fetchFn(DISCOVERY_URL);
    const endpoints = res.ok ? parseEndpoints(await res.json()) : null;
    if (endpoints) return new URL(endpoints.api).origin;
  } catch {
    // Offline or blocked: the default below.
  }
  return DEFAULT_API_URL;
}
