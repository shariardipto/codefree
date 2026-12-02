// SPDX-License-Identifier: Apache-2.0
// Markdown from model answers can't become markup (doc/10-security.md): raw HTML is text, and only http(s) links
// are links.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown, parseBlocks } from '../src/lib/markdown.js';

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe('Markdown', () => {
  it('renders the usual blocks and inline marks', () => {
    const out = html(
      '# Title\n\nSome **bold**, *em* and `code`.\n\n- one\n- two\n\n1. first\n\n```js\nconst x = "y"; // note\n```',
    );
    expect(out).toContain('<h3 class="font-semibold">Title</h3>');
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<em>em</em>');
    expect(out).toMatch(/<code[^>]*>code<\/code>/);
    expect(out).toContain('<li>one</li>');
    expect(out).toMatch(/<ol[^>]*><li>first<\/li><\/ol>/);
    expect(out).toContain('<figcaption');
    expect(out).toMatch(/<span class="font-semibold[^"]*">const<\/span>/);
    expect(out).toMatch(/<span class="text-emerald[^"]*">&quot;y&quot;<\/span>/);
  });

  it('shows raw HTML as text', () => {
    const out = html('<script>alert(1)</script> <img src=x onerror=alert(1)> <b>hi</b>');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<b>');
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('links only http and https', () => {
    const out = html(
      '[ok](https://example.com/a) [bad](javascript:alert(1)) [data](data:text/html,x) [rel](/local)',
    );
    expect(out).toContain(
      '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow"',
    );
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toContain('[bad](javascript:alert(1))');
  });

  it('takes any fence info string, and never stalls on a line', () => {
    const blocks = parseBlocks(
      'echo: x\n\n```notes.md\n# Notes\nremember this\n```\n```c++ title\nint a;\n```',
    );
    expect(blocks).toEqual([
      { kind: 'paragraph', lines: ['echo: x'] },
      { kind: 'code', lang: 'notes.md', text: '# Notes\nremember this' },
      { kind: 'code', lang: 'c++', text: 'int a;' },
    ]);
  });

  it('renders an unclosed fence, mid-stream, as code so far', () => {
    expect(parseBlocks('Look:\n```py\nprint(1)')).toEqual([
      { kind: 'paragraph', lines: ['Look:'] },
      { kind: 'code', lang: 'py', text: 'print(1)' },
    ]);
  });
});
