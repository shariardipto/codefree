// SPDX-License-Identifier: Apache-2.0
// Server-Sent Events: incremental parser and serializer (WHATWG event-stream format).
import type { SseEvent } from './types.js';

/** Incremental parser. Feed text chunks as they arrive; chunk boundaries may fall anywhere. */
export class SseParser {
  private buffer = '';
  private event: string | undefined;
  private data: string[] = [];

  push(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const out: SseEvent[] = [];
    let nl = this.buffer.search(/\r\n|\r|\n/);
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl);
      const sepLen = this.buffer.startsWith('\r\n', nl) ? 2 : 1;
      // A lone trailing '\r' may be the first half of '\r\n'; wait for more input.
      if (this.buffer[nl] === '\r' && sepLen === 1 && nl === this.buffer.length - 1) break;
      this.buffer = this.buffer.slice(nl + sepLen);
      this.line(line, out);
      nl = this.buffer.search(/\r\n|\r|\n/);
    }
    return out;
  }

  /** Call at end of stream: dispatches a final event that lacked its blank line. */
  flush(): SseEvent[] {
    const out: SseEvent[] = [];
    if (this.buffer.length > 0) {
      this.line(this.buffer, out);
      this.buffer = '';
    }
    this.line('', out);
    return out;
  }

  private line(line: string, out: SseEvent[]): void {
    if (line === '') {
      if (this.data.length > 0) {
        out.push(
          this.event === undefined
            ? { data: this.data.join('\n') }
            : { event: this.event, data: this.data.join('\n') },
        );
      }
      this.event = undefined;
      this.data = [];
      return;
    }
    if (line.startsWith(':')) return; // comment / keep-alive
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.data.push(value);
    else if (field === 'event') this.event = value;
  }
}

export function formatSse(event: SseEvent): string {
  const head = event.event === undefined ? '' : `event: ${event.event}\n`;
  return `${head}${event.data
    .split('\n')
    .map((l) => `data: ${l}`)
    .join('\n')}\n\n`;
}

/** Comment line that keeps idle proxies from closing long agent streams (doc/04-gateway.md). */
export const SSE_KEEPALIVE = ': keep-alive\n\n';

export const jsonEvent = (data: unknown, event?: string): SseEvent =>
  event === undefined ? { data: JSON.stringify(data) } : { event, data: JSON.stringify(data) };
