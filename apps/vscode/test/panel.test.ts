// SPDX-License-Identifier: Apache-2.0
// The panel's webview page (doc/10-security.md: the webview CSP): only the extension's own script runs, by nonce; no
// inline code, no network, no HTML from strings.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newNonce, panelCsp, panelHtml } from '../src/index.js';

const SOURCE = 'https://file+.vscode-resource.vscode-cdn.net';

describe('the panel page', () => {
  const nonce = newNonce();
  const html = panelHtml({
    cspSource: SOURCE,
    nonce,
    scriptUri: `${SOURCE}/ext/media/panel.js`,
    styleUri: `${SOURCE}/ext/media/panel.css`,
  });

  it('sends a strict CSP', () => {
    const csp = panelCsp(SOURCE, nonce);
    const directives = Object.fromEntries(
      csp.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]),
    );
    expect(directives).toEqual({
      'default-src': "'none'",
      'script-src': `'nonce-${nonce}'`,
      'style-src': SOURCE,
      'img-src': SOURCE,
      'font-src': SOURCE,
      'connect-src': "'none'",
      'form-action': "'none'",
      'base-uri': "'none'",
      'require-trusted-types-for': "'script'",
      'trusted-types': "'none'",
    });
    expect(csp).not.toMatch(/unsafe-|\*|https?:\/\/(?!file\+)/);
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${csp.replace(/'/g, "'")}">`);
  });

  it('loads one script, by nonce, with no inline code, handlers or styles', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.[1]).toContain(`nonce="${nonce}"`);
    expect(scripts[0]?.[1]).toContain(`src="${SOURCE}/ext/media/panel.js"`);
    expect(scripts[0]?.[2]).toBe('');
    expect(html).not.toMatch(/\son[a-z]+=|\sstyle=|<style|<iframe|<form/i);
  });

  it('uses a new nonce every time', () => {
    const nonces = new Set(Array.from({ length: 50 }, () => newNonce()));
    expect(nonces.size).toBe(50);
    expect(atob(nonce)).toHaveLength(18);
  });

  it('builds the DOM without HTML strings or eval', () => {
    const script = readFileSync(new URL('../media/panel.ts', import.meta.url), 'utf8');
    expect(script).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/,
    );
  });
});
