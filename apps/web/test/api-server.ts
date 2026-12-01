// SPDX-License-Identifier: Apache-2.0
// The real API on this computer (SQLite in memory, no web build, no browser), and a real CLI signed in to it: for
// tests that run the CLI as its own process (VS Code's, the desktop app's). Every client needs an account (ADR-049).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createApp, createNodeDeps } from '@codefree/api';
import { withClientIp } from '@codefree/auth';
import { serverSchema as s } from '@codefree/db';
import { serve } from '@hono/node-server';

export interface ApiServer {
  origin: string;
  /** A signed-in web session for a new account, as signing in on the website would make. */
  account(id: string): Promise<string>;
  close(): void;
}

export async function startApiServer(): Promise<ApiServer> {
  let handler: (request: Request) => Response | Promise<Response> = () =>
    new Response('starting', { status: 503 });
  const server = serve({
    fetch: (request: Request) => handler(withClientIp(request, '127.0.0.1')),
    port: 0,
    hostname: '127.0.0.1',
  });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const deps = createNodeDeps({
    dbPath: ':memory:',
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: origin,
    github: { clientId: 'gh-test', clientSecret: 'gh-test-secret' },
    keyEncryptionKey: 'k1:Ae6s1Q0V9mHq3xT2bY7cW4nR8pK5jL0dF1gS6hU2vZw',
  });
  const app = createApp(() => deps);
  handler = (request) => app.fetch(request);
  return {
    origin,
    async account(id) {
      const now = new Date();
      await deps.db.insert(s.user).values({
        id,
        name: 'Ada',
        email: `${id}@example.com`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      const token = `web-${id}`;
      await deps.db.insert(s.session).values({
        id: `s-${id}`,
        userId: id,
        token,
        expiresAt: new Date(Date.now() + 86_400_000),
        createdAt: now,
        updatedAt: now,
      });
      await deps.db.insert(s.device).values({
        id: `web-dev-${id}`,
        userId: id,
        sessionId: `s-${id}`,
        kind: 'web',
        name: 'Browser',
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
      });
      return token;
    },
    close() {
      server.close();
      deps.close();
    },
  };
}

const CLI_DIR = fileURLToPath(new URL('../../cli/', import.meta.url));
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';

/**
 * Signs the CLI in from source, in `env`'s home: `codefree login`, its code approved from a web session, as a person in
 * the browser would. Sets `env.CODEFREE_SERVER` to this API.
 */
export async function signInCli(api: ApiServer, env: Record<string, string | undefined>, account: string) {
  env.CODEFREE_SERVER = api.origin;
  const webToken = await api.account(account);
  const child = spawn(NPX, ['-y', 'bun@1.4.5', 'src/main.ts', 'login', '--name', 'test', '--json'], {
    cwd: CLI_DIR,
    env: { ...env, CI: 'true' } as NodeJS.ProcessEnv,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let approved = false;
  const approve = async (code: string) => {
    const auth = { authorization: `Bearer ${webToken}`, origin: api.origin };
    await fetch(`${api.origin}/api/auth/device?user_code=${code}`, { headers: auth });
    await fetch(`${api.origin}/api/auth/device/approve`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ userCode: code }),
    });
  };
  const onData = (chunk: Buffer) => {
    out += chunk.toString('utf8');
    const code = /confirm the code (\S+)\./.exec(out)?.[1];
    if (code && !approved) {
      approved = true;
      void approve(code);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const [status] = (await once(child, 'close')) as [number];
  if (status !== 0) throw new Error(`codefree login failed (${status}): ${out}`);
}
