// SPDX-License-Identifier: Apache-2.0
// Request guards for the local gateway (doc/10-security.md: a web page attacking the local gateway).
// REVIEW REQUIRED.
//  - Host allowlist: a DNS-rebinding page reaches 127.0.0.1 under its own hostname; only loopback names pass.
//  - No web page: a request with an Origin comes from a browser, and no page may call the gateway (ADR-040). Tools
//    (CLIs, IDEs, agents, the desktop app's main process) send none. The gateway never answers CORS.

/** The Host values the gateway answers to on `port`. */
export function loopbackHosts(port: number): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
}

export function hostAllowed(headers: Headers, allowedHosts: readonly string[]): boolean {
  const host = headers.get('host')?.trim().toLowerCase();
  return host !== undefined && allowedHosts.includes(host);
}

/** A web page's request: it carries an Origin. Tools' requests don't. */
export function fromWebPage(headers: Headers): boolean {
  return headers.has('origin');
}
