// SPDX-License-Identifier: Apache-2.0
// A small world for CLI tests: the real hosted API in-process (SQLite), a fixture provider, and devices that each
// have their own terminal, secret store and client database.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createNodeDeps } from '@codefree/api';
import { CLIENT_IP_HEADER } from '@codefree/auth';
import { buildCatalog, generateSigningKey, serializeCatalog, signCatalog } from '@codefree/catalog';
import { createVault } from '@codefree/crypto';
import { serverSchema as s } from '@codefree/db';
import { clientSchema } from '@codefree/db/client';
import { clientMigrationsDir } from '@codefree/db/node';
import { PROVIDERS } from '@codefree/registry';
import { DISCOVERY_URL } from '@codefree/shared';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { MemoryIo, MemorySecretStore, runCli, type Services } from '../src/index.js';

export const API = 'http://api.test';
export const PASSPHRASE = 'correct horse battery staple';
export const GROQ_KEY = 'gsk_test_key_abcdefghijklmnop';

const completion = (content: string) => ({
  id: 'c1',
  object: 'chat.completion',
  created: 1,
  model: 'qwen-coder',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
});

/** The test world's catalog key: devices trust it instead of the built-in one. */
const catalogKey = await generateSigningKey();

/** A signed catalog that knows one groq model (the fixture also serves llama-3.3-70b, which it doesn't know). */
export async function signedCatalog(context = 131_072) {
  const groq = PROVIDERS.find((p) => p.id === 'groq');
  const body = serializeCatalog(
    buildCatalog({
      manifests: [
        {
          id: 'groq',
          name: groq?.name ?? 'Groq',
          protocol: 'openai-chat',
          base_url: groq?.baseUrl ?? '',
          auth: { type: 'bearer' },
          discovery: { type: 'openai-models' },
          models_source: 'models.dev',
          status: 'unverified',
        },
      ],
      modelsDev: {
        groq: { models: { 'qwen-coder': { tool_call: true, limit: { context, output: 8192 } } } },
      },
      generatedAt: '2026-11-29T03:00:00.000Z',
    }),
  );
  return { body, sig: await signCatalog(body, catalogKey.privateKey) };
}

export function createWorld() {
  const deps = createNodeDeps({
    dbPath: ':memory:',
    secret: 'test-secret-0123456789-0123456789-0123456789',
    baseURL: API,
    github: { clientId: 'gh', clientSecret: 'gh-secret' },
  });
  const app = createApp(() => deps);
  const providerCalls: string[] = [];
  /** What the Worker serves as static assets at /catalog/v1/; tests swap or tamper with it. */
  const catalog: { body: string; sig: string } = { body: '', sig: '' };
  const catalogReady = signedCatalog().then((signed) => Object.assign(catalog, signed));

  const worldFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.origin === API && url.pathname === '/catalog/v1/catalog.json') {
      await catalogReady;
      return new Response(catalog.body, { headers: { 'content-type': 'application/json' } });
    }
    if (url.origin === API && url.pathname === '/catalog/v1/catalog.json.sig') {
      await catalogReady;
      return new Response(catalog.sig);
    }
    if (url.origin === API) return app.request(req);
    if (req.url === DISCOVERY_URL) return new Response('not found', { status: 404 });
    if (url.hostname === 'api.groq.com') {
      providerCalls.push(`${req.method} ${url.pathname}`);
      if (req.headers.get('authorization') !== `Bearer ${GROQ_KEY}`) {
        return Response.json({ error: { message: 'Invalid API key' } }, { status: 401 });
      }
      if (url.pathname.endsWith('/models'))
        return Response.json({ data: [{ id: 'llama-3.3-70b' }, { id: 'qwen-coder' }] });
      const body = (await req.json()) as { messages: Array<{ content: string }> };
      return Response.json(completion(`echo: ${body.messages.at(-1)?.content}`));
    }
    throw new TypeError(`fetch failed: ${req.url}`);
  }) as typeof globalThis.fetch;

  /** A web session for the account, as signing in on the website would create. */
  async function seedAccount(userId: string, email: string) {
    const now = new Date();
    await deps.db
      .insert(s.user)
      .values({ id: userId, name: 'Ada', email, emailVerified: true, createdAt: now, updatedAt: now });
    const token = `web-${userId}`;
    await deps.db.insert(s.session).values({
      id: `s-${userId}`,
      userId,
      token,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: now,
      updatedAt: now,
    });
    await deps.db.insert(s.device).values({
      id: `web-dev-${userId}`,
      userId,
      sessionId: `s-${userId}`,
      kind: 'web',
      name: 'Browser',
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    return token;
  }

  /** The web app's vault setup: a passphrase-wrapped vault key on the server. */
  async function createAccountVault(userId: string, webToken: string) {
    const vault = await createVault(userId, PASSPHRASE);
    const res = await app.request(
      new Request(`${API}/api/v1/vault`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${webToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...vault.record, previous_key_version: null }),
      }),
    );
    if (!res.ok) throw new Error(`vault setup failed: ${await res.text()}`);
    return vault;
  }

  /** Approves the CLI's pending device code from the web session, like a person in the browser would. */
  async function approve(io: MemoryIo, webToken: string, ip: string) {
    const code = /confirm the code (\S+)\./.exec(io.stderr.join('\n'))?.[1];
    if (!code) return;
    // Each machine's browser has its own address: the API limits code look-ups per address.
    const auth = { authorization: `Bearer ${webToken}`, origin: API, [CLIENT_IP_HEADER]: ip };
    await app.request(new Request(`${API}/api/auth/device?user_code=${code}`, { headers: auth }));
    await app.request(
      new Request(`${API}/api/auth/device/approve`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ userCode: code }),
      }),
    );
  }

  let browsers = 0;
  function device(
    options: {
      answers?: string[];
      stdin?: string;
      interactive?: boolean;
      webToken?: string;
      platform?: string;
      /** Answers requests to the local gateway (launch checks it is running). */
      gateway?: (request: Request) => Promise<Response>;
    } = {},
  ) {
    const io = new MemoryIo(options.answers ?? [], options.stdin ?? '', options.interactive ?? true);
    const browserIp = `203.0.113.${++browsers}`;
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite, { schema: clientSchema });
    migrate(db, { migrationsFolder: clientMigrationsDir });
    let time = Date.now();
    const home = mkdtempSync(join(tmpdir(), 'codefree-home-'));
    const launched: Array<{ command: string; args: string[]; env: Record<string, string> }> = [];
    const executed: Array<[string, string[]]> = [];
    const deviceFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (new URL(req.url).hostname === '127.0.0.1') {
        return options.gateway ? options.gateway(req) : Promise.reject(new TypeError('connection refused'));
      }
      return worldFetch(req);
    }) as typeof globalThis.fetch;
    const services: Services = {
      io,
      env: { CODEFREE_SERVER: API },
      fetch: deviceFetch,
      secrets: new MemorySecretStore(),
      db: async () => db,
      clock: {
        now: () => time,
        sleep: async (ms) => {
          if (options.webToken) await approve(io, options.webToken, browserIp);
          time += ms;
        },
      },
      version: '0.1.0',
      platform: options.platform ?? 'test',
      home,
      selfCommand: ['/opt/codefree/bin/codefree'],
      spawn: async (command, args, env) => {
        launched.push({ command, args, env });
        return 0;
      },
      exec: async (command, args) => {
        executed.push([command, args]);
        return '';
      },
      catalogKeys: [catalogKey.publicKey],
    };
    const run = (...argv: string[]) => runCli(argv, services);
    return { io, db, services, run, home, launched, executed };
  }

  return {
    deps,
    app,
    catalog,
    fetch: worldFetch,
    providerCalls,
    seedAccount,
    createAccountVault,
    device,
    close: () => deps.close(),
  };
}
