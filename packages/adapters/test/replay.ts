// SPDX-License-Identifier: Apache-2.0
// Replays recorded HTTP exchanges: asserts the outgoing request, returns the stored response. No network.

export interface Exchange {
  request: { method: string; url: string; headers?: Record<string, string>; body?: unknown };
  response: { status: number; headers?: Record<string, string>; body: string };
}

export interface Replay {
  fetch: typeof fetch;
  /** Requests actually sent, for extra assertions. */
  sent: Array<{ method: string; url: string; headers: Headers; body: unknown }>;
}

export function replay(...exchanges: Exchange[]): Replay {
  const queue = [...exchanges];
  const sent: Replay['sent'] = [];
  const replayFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const text = req.method === 'GET' ? '' : await req.text();
    const body = text ? JSON.parse(text) : undefined;
    sent.push({ method: req.method, url: req.url, headers: req.headers, body });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected request: ${req.method} ${req.url}`);
    const expected = next.request;
    if (req.method !== expected.method || req.url !== expected.url) {
      throw new Error(`expected ${expected.method} ${expected.url}, got ${req.method} ${req.url}`);
    }
    for (const [name, value] of Object.entries(expected.headers ?? {})) {
      if (req.headers.get(name) !== value)
        throw new Error(`header ${name}: expected ${value}, got ${req.headers.get(name)}`);
    }
    if (expected.body !== undefined && JSON.stringify(body) !== JSON.stringify(expected.body)) {
      throw new Error(
        `body mismatch:\nexpected ${JSON.stringify(expected.body)}\n     got ${JSON.stringify(body)}`,
      );
    }
    // Stream the body in small chunks so adapters see realistic chunk boundaries.
    const bytes = new TextEncoder().encode(next.response.body);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 11) controller.enqueue(bytes.slice(i, i + 11));
        controller.close();
      },
    });
    return new Response(stream, { status: next.response.status, headers: next.response.headers ?? {} });
  }) as typeof fetch;
  return { fetch: replayFetch, sent };
}
