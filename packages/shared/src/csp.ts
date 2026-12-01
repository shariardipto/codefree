// SPDX-License-Identifier: Apache-2.0
// The web app's security headers (doc/10-security.md, web app CSP). REVIEW REQUIRED: CSP changes need the
// maintainer. One definition for every host: the Worker serves them from the static `_headers` file the web build
// writes, the Docker server adds them to every HTML response, and the desktop app sends them from app://.
//
// Since Phase 5 the website runs no AI (ADR-040): pages talk to their own origin only. No provider origins, no
// loopback gateway (the desktop app's chat goes through its own origin), and no `'wasm-unsafe-eval'`: Argon2id left
// the browser with the vault (ADR-041).

/** The policy: everything from the page's own origin, nothing inline, no eval, Trusted Types with no policies. */
export function webCsp(): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    // The design system's fonts, bundled with the app (ADR-052).
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types',
  ].join('; ');
}

/** Every header the web app's HTML responses carry. */
export function webSecurityHeaders(): Record<string, string> {
  return {
    'content-security-policy': webCsp(),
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
export function webHeadersFile(): string {
  const lines = Object.entries(webSecurityHeaders()).map(([name, value]) => `  ${name}: ${value}`);
  return `/*\n${lines.join('\n')}\n`;
}
