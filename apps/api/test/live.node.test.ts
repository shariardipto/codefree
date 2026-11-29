// SPDX-License-Identifier: Apache-2.0
// The Docker server's live hub (doc/05-accounts-sync.md, live updates): a push by one device pings the user's other
// sockets, never the writer's own, and the upgrade needs a session like any API call.
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serverSchema as s } from '@codefree/db';
import { NodeLiveHub } from '@codefree/platform/node';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { createNodeDeps, liveIdentity } from '../src/node.js';

const hub = new NodeLiveHub();
let deps: ReturnType<typeof createNodeDeps>;
let server: Server;
let base: string;

async function seedDevice(userId: string, id: string) {
  const now = new Date();
  await deps.db.insert(s.session).values({
    id: `s-${id}`,
    userId,
    token: `tok-${id}`,
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: now,
    updatedAt: now,
  });
  await deps.db.insert(s.device).values({
    id,
    userId,
    sessionId: `s-${id}`,
    kind: 'cli',
    name: id,
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
  });
  return `tok-${id}`;
}

function open(token: string | null, path = '/api/v1/sync/live') {
  const ws = new WebSocket(
    `${base.replace('http', 'ws')}${path}`,
    token ? { headers: { authorization: `Bearer ${token}` } } : {},
  );
  const messages: string[] = [];
  ws.on('message', (data) => messages.push(String(data)));
  ws.on('error', () => {}); // refused upgrades end in an error event; the tests check the status instead
  return { ws, messages };
}

beforeAll(async () => {
  deps = createNodeDeps({
    dbPath: ':memory:',
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: 'http://127.0.0.1',
    liveHub: hub,
  });
  const app = createApp(() => deps);
  server = serve({
    fetch: (request: Request) => app.fetch(request),
    port: 0,
    hostname: '127.0.0.1',
  }) as Server;
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  hub.attach(server, '/api/v1/sync/live', liveIdentity(deps));
  const now = new Date();
  await deps.db.insert(s.user).values({
    id: 'u1',
    name: 'Ada',
    email: 'ada@example.com',
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
});

afterAll(() => {
  hub.close();
  server.close();
  deps.close();
});

describe('NodeLiveHub', () => {
  it("pings the user's other devices after a push, not the writer", async () => {
    const a = open(await seedDevice('u1', 'dev-a'));
    const b = open(await seedDevice('u1', 'dev-b'));
    await Promise.all([once(a.ws, 'open'), once(b.ws, 'open')]);
    expect(hub.connections('u1')).toBe(2);

    const res = await fetch(`${base}/api/v1/sync/push`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-dev-a', 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ item_id: crypto.randomUUID(), updated_at: Date.now(), deleted: false, ciphertext: 'AQID' }],
      }),
    });
    expect(res.status).toBe(200);
    const { rev } = (await res.json()) as { rev: number };
    await expect.poll(() => b.messages).toEqual([JSON.stringify({ t: 'rev', rev })]);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.messages).toEqual([]);

    a.ws.close();
    await once(a.ws, 'close');
    await expect.poll(() => hub.connections('u1')).toBe(1);
    b.ws.close();
  });

  it('refuses an upgrade without a valid session, or on another path', async () => {
    for (const [token, path, status] of [
      [null, '/api/v1/sync/live', 401],
      ['tok-nobody', '/api/v1/sync/live', 401],
      ['tok-dev-a', '/api/v1/elsewhere', 404],
    ] as const) {
      const { ws } = open(token, path);
      const [, response] = (await once(ws, 'unexpected-response')) as [unknown, { statusCode: number }];
      expect(response.statusCode).toBe(status);
      ws.terminate();
    }
  });

  it('answers a plain GET on the live route with 426', async () => {
    const res = await fetch(`${base}/api/v1/sync/live`, { headers: { authorization: 'Bearer tok-dev-b' } });
    expect(res.status).toBe(426);
  });
});
