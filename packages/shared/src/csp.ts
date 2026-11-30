// SPDX-License-Identifier: Apache-2.0
// The web app's security headers (doc/10-security.md, web app CSP). REVIEW REQUIRED: CSP changes need the
// maintainer. One definition for both hosts: the Worker serves them from the static `_headers` file the web build
// writes, and the Docker server adds them to every HTML response.

export interface WebHeadersOptions {
  /** Provider origins the Playground may call directly (catalog `browser.cors: true`), e.g. https://api.x.ai. */
  connectOrigins?: readonly string[];
}

/** Only https origins with no path; anything else is dropped rather than widening the policy. */
function cleanOrigins(origins: readonly string[]): string[] {
  const out = new Set<string>();
  for (const origin of origins) {
    try {
      const url = new URL(origin);
      if (url.protocol === 'https:' && !url.username && !url.password) out.add(url.origin);
    } catch {
      // not a URL
    }
  }
  return [...out].sort();
}

/**
 * The codefree gateway on the user's own computer, for the Playground once paired (doc/04-gateway.md, Pairing). By
 * address, never by name, on any port, since the user picks the gateway's port. The gateway answers only pages it
 * paired with, and only with their own token.
 */
export const LOOPBACK_GATEWAY = 'http://127.0.0.1:*';

/**
 * The policy. `'wasm-unsafe-eval'` lets Argon2id (hash-wasm) compile its WebAssembly; it allows no JS eval
 * (ADR-025).
 */
export function webCsp(options: WebHeadersOptions = {}): string {
  const connect = ["'self'", LOOPBACK_GATEWAY, ...cleanOrigins(options.connectOrigins ?? [])].join(' ');
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src ${connect}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types',
  ].join('; ');
}

/** Every header the web app's HTML responses carry. */
export function webSecurityHeaders(options: WebHeadersOptions = {}): Record<string, string> {
  return {
    'content-security-policy': webCsp(options),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}

/** Parses a `_headers` file as the web build writes it: one `/*` block of `  name: value` lines. The Docker
 * server and the desktop app read it, so every host sends the policy the build wrote. */
export function parseHeadersFile(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+([A-Za-z0-9-]+):\s*(.+)$/.exec(line);
    if (match) headers[(match[1] as string).toLowerCase()] = (match[2] as string).trim();
  }
  return headers;
}

/** The same headers as a Cloudflare static-assets `_headers` file, for every path. */
export function webHeadersFile(options: WebHeadersOptions = {}): string {
  const lines = Object.entries(webSecurityHeaders(options)).map(([name, value]) => `  ${name}: ${value}`);
  return `/*\n${lines.join('\n')}\n`;
}
