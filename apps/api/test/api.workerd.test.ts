// SPDX-License-Identifier: Apache-2.0
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { serverSchema } from '@codefree/db';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/entry.worker.js';
import { accountSuite } from './account.suite.js';
import { apiSuite, type Harness } from './api.suite.js';
import { settingsSuite } from './settings.suite.js';
import { usageSuite } from './usage.suite.js';

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const harness = (): Harness => ({
  fetch: async (request) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  },
  db: () => drizzle(env.DB, { schema: serverSchema }),
});
apiSuite('workerd', harness);
accountSuite('workerd', harness);
settingsSuite('workerd', harness);
usageSuite('workerd', harness);

function nextMessage(ws: WebSocket, timeoutMs = 2000): Promise<string | 'timeout'> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve('timeout'), timeoutMs);
    ws.addEventListener(
      'message',
      (e) => {
        clearTimeout(t);
        resolve(String(e.data));
      },
      { once: true },
    );
  });
}

async function connect(userId: string, deviceId: string): Promise<WebSocket> {
  const stub = env.SYNC_HUB.get(env.SYNC_HUB.idFromName(userId));
  const res = await stub.fetch('http://sync-hub/', {
    headers: { upgrade: 'websocket', 'x-codefree-device': deviceId },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (!ws) throw new Error('no websocket');
  ws.accept();
  return ws;
}

describe('SyncHub Durable Object', () => {
  it('pings every device except the writer, and only that user’s devices', async () => {
    const writer = await connect('user-a', 'dev-1');
    const reader = await connect('user-a', 'dev-2');
    const stranger = await connect('user-b', 'dev-9');
    const got = {
      writer: nextMessage(writer, 300),
      reader: nextMessage(reader),
      stranger: nextMessage(stranger, 300),
    };

    const sent = await env.SYNC_HUB.get(env.SYNC_HUB.idFromName('user-a')).notify(7, 'dev-1');
    expect(sent).toBe(1);
    expect(JSON.parse((await got.reader) as string)).toEqual({ t: 'rev', rev: 7 });
    expect(await got.writer).toBe('timeout');
    expect(await got.stranger).toBe('timeout');
  });

  it('refuses plain HTTP', async () => {
    const res = await env.SYNC_HUB.get(env.SYNC_HUB.idFromName('u')).fetch('http://sync-hub/');
    expect(res.status).toBe(426);
  });
});
