// SPDX-License-Identifier: Apache-2.0
// Markdown for model answers (doc/10-security.md: sanitized, raw HTML off). REVIEW REQUIRED. It builds React
// elements, never an HTML string, so nothing in an answer can become markup or script: raw HTML shows as text,
// links must be http(s), and images aren't rendered. Unclosed code fences (mid-stream) render as code so far.
import type { ReactNode } from 'react';

const SAFE_URL = /^https?:\/\/[^\s]+$/i;

// ---------------------------------------------------------------------------------------------------------------
// Code highlighting: a small tokenizer for strings, comments, numbers and common keywords. Colours only.

const KEYWORDS = new Set(
  (
    'async await break case catch class const continue def default del do elif else except export extends false ' +
    'finally fn for from function if import in interface is lambda let match new None nil null pass pub raise ' +
    'return self static struct switch this throw true try type typeof use var void while with yield True False'
  ).split(' '),
);

const TOKEN =
  /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)/g;

export function highlight(code: string, lang: string): ReactNode[] {
  // `#` starts a comment only in languages that use it.
  const hashComments = /^(py|python|sh|bash|shell|zsh|rb|ruby|yaml|yml|toml|r)$/i.test(lang);
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of code.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    const [text, comment, str, num, word] = m;
    if (comment?.startsWith('#') && !hashComments) continue;
    if (at > last) out.push(code.slice(last, at));
    const key = `t${i++}`;
    if (comment)
      out.push(
        <span key={key} className="text-zinc-500 italic">
          {text}
        </span>,
      );
    else if (str)
      out.push(
        <span key={key} className="text-emerald-700 dark:text-emerald-400">
          {text}
        </span>,
      );
    else if (num)
      out.push(
        <span key={key} className="text-amber-700 dark:text-amber-400">
          {text}
        </span>,
      );
    else if (word && KEYWORDS.has(word))
      out.push(
        <span key={key} className="font-semibold text-violet-700 dark:text-violet-400">
          {text}
        </span>,
      );
    else out.push(text);
    last = at + text.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Inline: `code`, **bold**, *em* or _em_, [text](https://…).

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)|(\[[^\]\n]+\]\([^)\s]+\))/g;

export function inline(text: string, prefix = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    const [token, code, bold, em, link] = m;
    if (at > last) out.push(text.slice(last, at));
    const key = `${prefix}${i++}`;
    if (code)
      out.push(
        <code key={key} className="rounded bg-zinc-100 px-1 font-mono text-[0.9em] dark:bg-zinc-800">
          {token.slice(1, -1)}
        </code>,
      );
    else if (bold) out.push(<strong key={key}>{inline(token.slice(2, -2), key)}</strong>);
    else if (em) out.push(<em key={key}>{inline(token.slice(1, -1), key)}</em>);
    else if (link) {
      const parts = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const label = parts?.[1] ?? token;
      const url = parts?.[2] ?? '';
      out.push(
        SAFE_URL.test(url) ? (
          <a key={key} href={url} target="_blank" rel="noopener noreferrer nofollow" className="underline">
            {label}
          </a>
        ) : (
          token
        ),
      );
    }
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks: fenced code, headings, lists, paragraphs.

type Block =
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'paragraph'; lines: string[] };

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    // A fence's info string may be anything (```ts, ```notes.md, ```c++ title): its first word names the language.
    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i] as string)) body.push(lines[i++] as string);
      i++; // the closing fence, if any
      const lang = (fence[1] ?? '').trim().split(/\s+/)[0] ?? '';
      blocks.push({ kind: 'code', lang: /^[\w+.#-]*$/.test(lang) ? lang : '', text: body.join('\n') });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: (heading[1] as string).length, text: heading[2] ?? '' });
      i++;
      continue;
    }
    const bullet = /^\s*(?:[-*+]|(\d+)[.)])\s+/.exec(line);
    if (bullet) {
      const ordered = bullet[1] !== undefined;
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(lines[i] as string);
        if (!m || (m[1] !== undefined) !== ordered) break;
        items.push(m[2] ?? '');
        i++;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] as string).trim() &&
      !/^\s*```/.test(lines[i] as string) &&
      !/^(#{1,6})\s/.test(lines[i] as string) &&
      !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i] as string)
    )
      para.push(lines[i++] as string);
    // Every pass consumes at least one line, so no input can stall the parser.
    if (para.length === 0) para.push(lines[i++] as string);
    blocks.push({ kind: 'paragraph', lines: para });
  }
  return blocks;
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-3 leading-relaxed">
      {parseBlocks(text).map((block, b) => {
        const key = `b${b}`;
        switch (block.kind) {
          case 'code':
            return (
              <figure key={key} className="overflow-x-auto rounded-md bg-zinc-100 dark:bg-zinc-800">
                {block.lang && (
                  <figcaption className="px-3 pt-2 text-xs text-zinc-600 dark:text-zinc-400">
                    {block.lang}
                  </figcaption>
                )}
                <pre className="p-3 font-mono text-sm">
                  <code>{highlight(block.text, block.lang)}</code>
                </pre>
              </figure>
            );
          case 'heading':
            // Answers sit under the page's own headings, so they start at h3.
            return block.level <= 2 ? (
              <h3 key={key} className="font-semibold">
                {inline(block.text, key)}
              </h3>
            ) : (
              <h4 key={key} className="font-medium">
                {inline(block.text, key)}
              </h4>
            );
          case 'list': {
            const items = block.items.map((item, n) => (
              <li key={`${key}-${n}`}>{inline(item, `${key}-${n}`)}</li>
            ));
            return block.ordered ? (
              <ol key={key} className="list-decimal pl-6">
                {items}
              </ol>
            ) : (
              <ul key={key} className="list-disc pl-6">
                {items}
              </ul>
            );
          }
          case 'paragraph':
            return (
              <p key={key}>
                {block.lines.flatMap((l, n) =>
                  n === 0
                    ? inline(l, `${key}-${n}`)
                    : [<br key={`${key}-br${n}`} />, ...inline(l, `${key}-${n}`)],
                )}
              </p>
            );
        }
        return null;
      })}
    </div>
  );
}
