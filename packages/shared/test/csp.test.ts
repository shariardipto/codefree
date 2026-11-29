// SPDX-License-Identifier: Apache-2.0
// The web app's CSP (doc/10-security.md): what it allows, and that provider origins can't widen it.
import { describe, expect, it } from 'vitest';
import { webCsp, webHeadersFile, webSecurityHeaders } from '../src/index.js';

describe('web security headers', () => {
  it('is strict by default', () => {
    const csp = webCsp();
    expect(csp).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; " +
        "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; " +
        "require-trusted-types-for 'script'; trusted-types",
    );
    expect(csp).not.toMatch(/'unsafe-inline'|'unsafe-eval'|\*/);
  });

  it('adds only clean https provider origins to connect-src', () => {
    const csp = webCsp({
      connectOrigins: [
        'https://api.x.ai/v1/chat',
        'https://api.x.ai',
        'http://insecure.test',
        "https://evil.test; script-src 'unsafe-inline'",
        'https://user:pw@creds.test',
        'not a url',
        'https://api.anthropic.com',
      ],
    });
    expect(csp).toContain("connect-src 'self' https://api.anthropic.com https://api.x.ai;");
    expect(csp).not.toContain('insecure.test');
    expect(csp).not.toContain('creds.test');
    expect(csp).not.toContain("'unsafe-inline'");
  });

  it('writes the same headers as a static _headers file', () => {
    const headers = webSecurityHeaders();
    expect(headers['x-content-type-options']).toBe('nosniff');
    const file = webHeadersFile();
    expect(file.startsWith('/*\n')).toBe(true);
    for (const [name, value] of Object.entries(headers)) expect(file).toContain(`  ${name}: ${value}\n`);
  });
});
