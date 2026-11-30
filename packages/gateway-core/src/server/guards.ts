// SPDX-License-Identifier: Apache-2.0
// Request guards for the local gateway (doc/10-security.md: a web page attacking the local gateway).
// REVIEW REQUIRED.
//  - Host allowlist: a DNS-rebinding page reaches 127.0.0.1 under its own hostname; only loopback names pass.
//  - No wildcard CORS: a browser request from an origin that isn't allowed is refused outright.

/** The Host values the gateway answers to on `port`. */
export function loopbackHosts(port: number): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
}

export function hostAllowed(headers: Headers, allowedHosts: readonly string[]): boolean {
  const host = headers.get('host')?.trim().toLowerCase();
  return host !== undefined && allowedHosts.includes(host);
}

export type OriginCheck = { ok: true; corsHeaders: Record<string, string> } | { ok: false };

/** Chrome's private-network preflight asks before a public page reaches 127.0.0.1; a yes goes only to allowed pages. */
const privateNetwork = (headers: Headers): Record<string, string> =>
  headers.get('access-control-request-private-network') === 'true'
    ? { 'access-control-allow-private-network': 'true' }
    : {};

/** Requests without an Origin (CLIs, IDEs) pass. Browser requests pass only from an allowed origin. */
export function checkOrigin(headers: Headers, allowedOrigins: readonly string[]): OriginCheck {
  const origin = headers.get('origin');
  if (origin === null) return { ok: true, corsHeaders: {} };
  if (!allowedOrigins.includes(origin)) return { ok: false };
  return {
    ok: true,
    corsHeaders: {
      ...privateNetwork(headers),
      'access-control-allow-origin': origin,
      'access-control-allow-headers':
        'authorization, content-type, x-api-key, anthropic-version, anthropic-beta',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-expose-headers': 'x-codefree-route',
      'access-control-max-age': '600',
      vary: 'origin',
    },
  };
}

/** CORS for the pairing endpoints: any page may ask to pair; nothing is allowed until the user approves. */
export function pairingCors(headers: Headers): Record<string, string> {
  const origin = headers.get('origin');
  return origin
    ? {
        ...privateNetwork(headers),
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-max-age': '600',
        vary: 'origin',
      }
    : {};
}
