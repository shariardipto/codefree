// SPDX-License-Identifier: Apache-2.0
// `codefree gateway pair` (doc/07-clients.md, Playground): a web page asks the running gateway, the user types the
// code the page shows, and the page gets a token that works only from its origin, until `tokens revoke`.
import { afterAll, describe, expect, it } from 'vitest';
import { createLocalGateway, type LocalGateway } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { API, createWorld, PASSPHRASE } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

const PAGE = 'https://codefree.example';
const ORIGIN_HOST = '127.0.0.1:4141';

/** A device whose gateway runs in this process, and a browser page that talks to it. */
async function setup(options: { interactive?: boolean; webToken?: string } = {}) {
  const answers: string[] = [];
  let gateway: LocalGateway | undefined;
  const d = world.device({
    answers,
    interactive: options.interactive ?? true,
    ...(options.webToken ? { webToken: options.webToken } : {}),
    gateway: (request) => (gateway as LocalGateway).handler(request),
  });
  gateway = await createLocalGateway(d.services);
  const page = (path: string, init: { method?: string; token?: string; origin?: string | null } = {}) =>
    (gateway as LocalGateway).handler(
      new Request(`http://${ORIGIN_HOST}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          host: ORIGIN_HOST,
          ...(init.origin === null ? {} : { origin: init.origin ?? PAGE }),
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        },
      }),
    );
  const ask = async () =>
    (await (await page('/pair/request', { method: 'POST' })).json()) as { id: string; code: string };
  const poll = async (id: string) =>
    (await (await page(`/pair/${id}`)).json()) as { state: string; token?: string };
  return { d, answers, page, ask, poll };
}

describe('codefree gateway pair', () => {
  it('pairs the page whose code the user types, and its token works only from that page until revoked', async () => {
    const { d, answers, page, ask, poll } = await setup();
    const { id, code } = await ask();
    answers.push(code.toLowerCase().replace('-', ' '));
    expect(await d.run('gateway', 'pair', '--json')).toBe(ExitCode.ok);
    expect(d.io.asked.at(-1)).toContain(`${PAGE} is asking to use this gateway`);
    expect(d.io.json()).toEqual({ paired: [PAGE], refused: [] });

    const reply = await poll(id);
    expect(reply.state).toBe('approved');
    const token = reply.token as string;
    expect((await page('/v1/models', { token })).status).toBe(200);
    expect((await page('/v1/models', { token, origin: 'https://evil.example' })).status).toBe(403);
    expect((await page('/v1/models', { token, origin: null })).status).toBe(403);

    expect(await d.run('tokens', 'list', '--json')).toBe(ExitCode.ok);
    const [listed] = d.io.json<Array<{ id: string; tool: string; origin: string }>>();
    expect(listed).toMatchObject({ tool: 'web', origin: PAGE });
    expect(await d.run('tokens', 'revoke', listed?.id as string)).toBe(ExitCode.ok);
    expect((await page('/v1/models', { token })).status).toBe(403);
  });

  it('refuses a request when the typed code does not match, or nothing is typed', async () => {
    const { d, answers, ask, poll } = await setup();
    const wrong = await ask();
    const empty = await ask();
    answers.push('AAAA-AAAA', '');
    expect(await d.run('gateway', 'pair', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual({ paired: [], refused: [PAGE, PAGE] });
    expect(await poll(wrong.id)).toEqual({ state: 'gone' });
    expect(await poll(empty.id)).toEqual({ state: 'gone' });
  });

  it('takes the code as a flag where it cannot prompt, and says what to do when nothing matches', async () => {
    const { d, ask, poll } = await setup({ interactive: false });
    expect(await d.run('gateway', 'pair', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual({ pending: [] });

    const { id, code } = await ask();
    expect(await d.run('gateway', 'pair', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual({ pending: [{ origin: PAGE, code }] });
    expect(await d.run('gateway', 'pair', '--code', 'ZZZZ-ZZZZ')).toBe(ExitCode.error);
    // The desktop app approves only its own page: a code from another origin pairs nothing.
    expect(await d.run('gateway', 'pair', '--code', code, '--origin', 'app://codefree')).toBe(ExitCode.error);
    expect(d.io.stderr.join('\n')).toContain('Nothing was paired');
    expect((await poll(id)).state).toBe('pending');
    expect(await d.run('gateway', 'pair', '--code', code, '--json')).toBe(ExitCode.ok);
    expect((await poll(id)).state).toBe('approved');
  });

  it('makes no call to the API, even signed in', async () => {
    const webToken = await world.seedAccount('u-pair', 'pair@example.com');
    await world.createAccountVault('u-pair', webToken);
    const { d, answers, page, ask, poll } = await setup({ webToken });
    answers.push(PASSPHRASE);
    expect(await d.run('login', '--json')).toBe(ExitCode.ok);
    const hosted: string[] = [];
    const fetchFn = d.services.fetch;
    d.services.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url.startsWith(API)) hosted.push(`${request.method} ${new URL(request.url).pathname}`);
      return fetchFn(request);
    }) as typeof fetch;
    const { id, code } = await ask();
    answers.push(code);
    expect(await d.run('gateway', 'pair', '--json')).toBe(ExitCode.ok);
    const { token } = await poll(id);
    expect((await page('/v1/models', { token: token as string })).status).toBe(200);
    expect(hosted).toEqual([]);
  });

  it('says so when the gateway is not running', async () => {
    const d = world.device({ interactive: false });
    expect(await d.run('gateway', 'pair')).toBe(ExitCode.error);
    expect(d.io.stderr.join('\n')).toContain('codefree gateway start');
  });
});
