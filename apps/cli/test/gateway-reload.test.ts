// SPDX-License-Identifier: Apache-2.0
// A running gateway sees changes made on this machine (doc/04-gateway.md, /local): the sync hub never pings the
// device that made a change, and the CLI, its gateway and the desktop app are one device, so the CLI tells the
// gateway to reload after each change, and `codefree bridge` pulls after the desktop app pushes.
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { createLocalGateway, gatewayAdminToken, type LocalGateway } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { readLines } from '../src/io.js';
import { createWorld, GROQ_KEY, PASSPHRASE } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

/** A device whose gateway runs in this process; every request it makes is recorded. */
async function withGateway(options: { webToken?: string; answers?: string[] } = {}) {
  let gateway: LocalGateway | undefined;
  const d = world.device({
    interactive: options.answers !== undefined,
    ...(options.answers ? { answers: options.answers } : {}),
    ...(options.webToken ? { webToken: options.webToken } : {}),
    stdin: `${GROQ_KEY}\n`,
    gateway: (request) => (gateway as LocalGateway).handler(request),
  });
  gateway = await createLocalGateway(d.services);
  const status = async () => {
    const admin = await gatewayAdminToken(d.services);
    const res = await (gateway as LocalGateway).handler(
      new Request('http://127.0.0.1:4141/local/status', {
        headers: { host: '127.0.0.1:4141', authorization: `Bearer ${admin}` },
      }),
    );
    return (await res.json()) as { connections: number; profiles: number };
  };
  const sent: string[] = [];
  const fetchFn = d.services.fetch;
  d.services.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push(`${request.method} ${request.url}`);
    return fetchFn(request);
  }) as typeof fetch;
  return { d, status, sent };
}

describe('a running gateway and changes made on this machine', () => {
  it('reloads after a local change, with no restart', async () => {
    const { d, status } = await withGateway();
    expect(await status()).toMatchObject({ connections: 0, profiles: 0 });
    expect(await d.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    expect(await d.run('profiles', 'add', 'coding', '--model', 'qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await status()).toMatchObject({ connections: 1, profiles: 1 });
  });

  it('pulls what the desktop app pushed through the bridge, and the gateway reloads', async () => {
    const webToken = await world.seedAccount('u-reload', 'reload@example.com');
    await world.createAccountVault('u-reload', webToken);
    const { d, sent } = await withGateway({ webToken, answers: [PASSPHRASE] });
    expect(await d.run('login', '--json')).toBe(ExitCode.ok);

    const toBridge = new PassThrough();
    const fromBridge = new PassThrough();
    d.services.stdio = { lines: readLines(toBridge), write: (text) => fromBridge.write(text) };
    const done = d.run('bridge', '--stdio').finally(() => fromBridge.end());
    const answers = readLines(fromBridge)[Symbol.asyncIterator]();
    sent.length = 0;
    const tombstone = {
      item_id: crypto.randomUUID(),
      updated_at: Date.now(),
      deleted: true,
      ciphertext: null,
    };
    toBridge.write(
      `${JSON.stringify({ id: 1, kind: 'api', method: 'POST', path: '/api/v1/sync/push', body: JSON.stringify({ items: [tombstone] }) })}\n`,
    );
    const { value } = await answers.next();
    expect(JSON.parse(value as string)).toMatchObject({ id: 1, status: 200 });
    toBridge.end();
    expect(await done).toBe(ExitCode.ok);

    const push = sent.findIndex((s) => s.endsWith('/api/v1/sync/push'));
    const pull = sent.findIndex((s, i) => i > push && s.includes('/api/v1/sync/pull'));
    const reload = sent.findIndex((s, i) => i > pull && s === 'POST http://127.0.0.1:4141/local/reload');
    expect(
      [push, pull, reload].every((i) => i >= 0),
      sent.join('\n'),
    ).toBe(true);
  });
});
