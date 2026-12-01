// SPDX-License-Identifier: Apache-2.0
// A small world for CLI tests: the real hosted API in-process (SQLite), a fixture provider, and devices that each
// have their own terminal, secret store and client database.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createNodeDeps } from '@codefree/api';
import { CLIENT_IP_HEADER } from '@codefree/auth';
import {
  buildCatalog,
  generateSigningKey,
  type Liveness,
  serializeCatalog,
  signCatalog,
} from '@codefree/catalog';
import { serverSchema as s } from '@codefree/db';
import { clientSchema } from '@codefree/db/client';
import { clientMigrationsDir } from '@codefree/db/node';
import { PROVIDERS } from '@codefree/registry';
import { DISCOVERY_URL } from '@codefree/shared';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { ExitCode, MemoryIo, MemorySecretStore, runCli, type Services } from '../src/index.js';

export const API = 'http://api.test';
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
export async function signedCatalog(
  context = 131_072,
  groqProbe?: Liveness,
  /** More manifest fields for groq, such as a free tier. */
  groqExtra: Record<string, unknown> = {},
  /** Free-list tests: groq's free models by name, and a catalog provider without a free rule. */
  free: { groqIds?: string[]; withPaidProvider?: boolean; groqRule?: Record<string, unknown> } = {},
) {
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
          ...groqExtra,
        },
        ...(free.withPaidProvider
          ? [
              {
                id: 'cerebras',
                name: 'Cerebras',
                protocol: 'openai-chat',
                base_url: 'https://api.cerebras.ai/v1',
                auth: { type: 'bearer' },
                discovery: { type: 'openai-models' },
                status: 'unverified' as const,
              },
            ]
          : []),
      ],
      modelsDev: {
        groq: { models: { 'qwen-coder': { tool_call: true, limit: { context, output: 8192 } } } },
      },
      ...(groqProbe ? { liveness: { groq: groqProbe } } : {}),
      // Every groq model in the test world is free, so the fixtures route (ADR-045).
      freeRules: {
        groq: {
          kind: 'plan',
          ...(free.groqIds ? { rule: 'named' as const, ids: free.groqIds } : { rule: 'all' as const }),
          billing_note: 'Keep billing off.',
          ...free.groqRule,
          source: ['https://example.com/groq'],
          checked: '2026-11-29',
        },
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
    // A test-only key-encryption key (ADR-041).
    keyEncryptionKey: 'k1:Ae6s1Q0V9mHq3xT2bY7cW4nR8pK5jL0dF1gS6hU2vZw',
  });
  const app = createApp(() => deps);
  /** Set to stop the API: every call to it fails as if the server were down. */
  const api = { down: false };
  const providerCalls: string[] = [];
  /** Scripted groq answers by model: a test returns its own Response (given the usual answer's body). */
  const groqAnswers = new Map<string, (usual: unknown) => Response>();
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
    if (url.origin === API) {
      if (api.down) throw new TypeError('fetch failed: connection refused');
      return app.request(req);
    }
    if (req.url === DISCOVERY_URL) return new Response('not found', { status: 404 });
    if (url.hostname === 'api.groq.com') {
      providerCalls.push(`${req.method} ${url.pathname}`);
      if (req.headers.get('authorization') !== `Bearer ${GROQ_KEY}`) {
        return Response.json({ error: { message: 'Invalid API key' } }, { status: 401 });
      }
      if (url.pathname.endsWith('/models'))
        return Response.json({ data: [{ id: 'llama-3.3-70b' }, { id: 'qwen-coder' }] });
      if (url.pathname.endsWith('/embeddings')) {
        const { model } = (await req.json()) as { model: string };
        return Response.json({
          object: 'list',
          data: [{ object: 'embedding', index: 0, embedding: [0.5, -0.25, 1] }],
          model,
          usage: { prompt_tokens: 2, total_tokens: 2 },
        });
      }
      const body = (await req.json()) as { model: string; messages: Array<{ content: string }> };
      const scripted = groqAnswers.get(body.model)?.(completion(`echo: ${body.messages.at(-1)?.content}`));
      if (scripted) return scripted;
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

  /**
   * What the website does when someone connects Groq and picks a model (Phase 5): the key goes to the key store, then
   * the settings document gets the connection and a pinned `coding` profile.
   */
  async function addFromWeb(webToken: string) {
    const connectionId = crypto.randomUUID();
    const call = async (path: string, init: RequestInit) => {
      const res = await worldFetch(`${API}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${webToken}`, 'content-type': 'application/json', ...init.headers },
      });
      if (!res.ok) throw new Error(`${path} failed: ${res.status} ${await res.text()}`);
      return res.json() as Promise<Record<string, unknown>>;
    };
    const { version } = await call(`/api/v1/keys/${connectionId}`, {
      method: 'PUT',
      body: JSON.stringify({ key: GROQ_KEY }),
    });
    const settings = {
      format: 1,
      connections: [
        {
          id: connectionId,
          provider: 'groq',
          label: 'Groq',
          enabled: true,
          model: 'qwen-coder',
          models: ['qwen-coder'],
          key_hint: GROQ_KEY.slice(-4),
        },
      ],
      profiles: [
        { name: 'coding', mode: 'pinned', models: [{ model: 'qwen-coder', connection_id: connectionId }] },
      ],
      aliases: [],
      mcp_servers: [],
      preferences: {},
    };
    await call('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings }),
      headers: { 'if-match': `"${version}"` },
    });
    return connectionId;
  }

  let browsers = 0;
  let autoAccounts = 0;
  function device(
    options: {
      answers?: string[];
      stdin?: string;
      interactive?: boolean;
      webToken?: string;
      platform?: string;
      /** Answers requests to the local gateway (launch checks it is running). */
      gateway?: (request: Request) => Promise<Response>;
      /** Answers Groq's chat completions instead of the echo fixture: a scripted model, for the agent. */
      model?: typeof globalThis.fetch;
      /**
       * Every client needs an account (ADR-049): a device without a webToken signs in to a new account before its
       * first command, unless this is false. A test that passes a webToken signs in itself.
       */
      signedIn?: boolean;
    } = {},
  ) {
    let webToken = options.webToken;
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
      const url = new URL(req.url);
      if (url.hostname === '127.0.0.1') {
        return options.gateway ? options.gateway(req) : Promise.reject(new TypeError('connection refused'));
      }
      if (options.model && url.hostname === 'api.groq.com' && url.pathname.endsWith('/chat/completions')) {
        providerCalls.push(`${req.method} ${url.pathname}`);
        if (req.headers.get('authorization') !== `Bearer ${GROQ_KEY}`)
          return Response.json({ error: { message: 'Invalid API key' } }, { status: 401 });
        return options.model(req);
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
          if (webToken) await approve(io, webToken, browserIp);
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
    const SELF_SIGNING = new Set(['login', 'logout', 'help', 'version']);
    const run = async (...argv: string[]) => {
      if (
        options.signedIn !== false &&
        !options.webToken &&
        !SELF_SIGNING.has(argv[0] ?? '') &&
        !argv.includes('--help') &&
        !(await services.secrets.get('session'))
      ) {
        const n = ++autoAccounts;
        webToken = await seedAccount(`u-auto-${n}`, `auto${n}@example.com`);
        const stdin = io.stdin;
        const code = await runCli(['login', '--name', `test-${n}`, '--json'], services);
        io.stdin = stdin;
        if (code !== ExitCode.ok) throw new Error(`test sign-in failed: ${io.stdout.at(-1)}`);
      }
      return runCli(argv, services);
    };
    return { io, db, services, run, home, launched, executed };
  }

  return {
    deps,
    api,
    app,
    catalog,
    fetch: worldFetch,
    providerCalls,
    groqAnswers,
    seedAccount,
    addFromWeb,
    device,
    close: () => {
      deps.close();
    },
  };
}
