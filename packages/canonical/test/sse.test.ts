// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { formatSse, SseParser } from '../src/index.js';

describe('SseParser', () => {
  it('handles events split at any byte, CRLF, comments and multi-line data', () => {
    const text = 'event: a\r\ndata: one\r\ndata: two\r\n\r\n: comment\n\ndata: {"x":1}\n\n';
    for (const size of [1, 2, 3, 5, 100]) {
      const p = new SseParser();
      const out = [];
      for (let i = 0; i < text.length; i += size) out.push(...p.push(text.slice(i, i + size)));
      out.push(...p.flush());
      expect(out).toEqual([{ event: 'a', data: 'one\ntwo' }, { data: '{"x":1}' }]);
    }
  });

  it('dispatches a final event that lacks its blank line on flush', () => {
    const p = new SseParser();
    expect(p.push('data: [DONE]')).toEqual([]);
    expect(p.flush()).toEqual([{ data: '[DONE]' }]);
  });

  it('round-trips through formatSse', () => {
    const p = new SseParser();
    const ev = { event: 'message_start', data: '{"a":1}\nline2' };
    expect(p.push(formatSse(ev))).toEqual([ev]);
  });
});
