// SPDX-License-Identifier: Apache-2.0
// The web app's CSP (doc/10-security.md): since Phase 5 (ADR-040, ADR-041) pages talk to their own origin only.
import { describe, expect, it } from 'vitest';
import { webCsp, webHeadersFile, webSecurityHeaders } from '../src/index.js';

describe('web security headers', () => {
  it('is strict: the page’s own origin only, nothing inline, no eval', () => {
    const csp = webCsp();
    expect(csp).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; " +
        "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; " +
        "require-trusted-types-for 'script'; trusted-types",
    );
    expect(csp).not.toMatch(/'unsafe-inline'|'unsafe-eval'|'wasm-unsafe-eval'|\*|https?:/);
  });

  it('writes the same headers as a static _headers file', () => {
    const headers = webSecurityHeaders();
    expect(headers['x-content-type-options']).toBe('nosniff');
    const file = webHeadersFile();
    expect(file.startsWith('/*\n')).toBe(true);
    for (const [name, value] of Object.entries(headers)) expect(file).toContain(`  ${name}: ${value}\n`);
  });
});
