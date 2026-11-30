#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// The `codefree` binary (Bun; doc/03-stack.md). Builds the real services and runs the CLI.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ClientDb } from '@codefree/db/client';
import { clientSchema } from '@codefree/db/client';
import { clientMigrationsDir } from '@codefree/db/node';
import packageJson from '../package.json' with { type: 'json' };
import { resolveServer } from './api.js';
import { parseArgs } from './args.js';
import { runCli } from './cli.js';
import { createLocalGateway } from './gateway-runtime.js';
import { MIGRATION_FILES, MIGRATION_JOURNAL } from './generated/migrations.js';
import { type CliIo, readLines } from './io.js';
import { startLiveSync } from './live.js';
import { chooseSecretStore, type Exec } from './secrets.js';
import { type GatewayHost, type Services, systemClock } from './services.js';

declare const Bun: {
  serve(options: { hostname: string; port: number; fetch: (request: Request) => Promise<Response> }): {
    stop(): void;
  };
};

/** From package.json: a release sets it, and release.yml checks it matches the tag. */
export const VERSION: string = packageJson.version;

function configDir(): string {
  const env = process.env;
  if (env.CODEFREE_HOME) return env.CODEFREE_HOME;
  if (process.platform === 'win32')
    return join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'codefree');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'codefree');
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'codefree');
}

const exec: Exec = (command, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = execFile(command, args, { timeout: 10_000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    if (stdin !== undefined) child.stdin?.end(stdin);
  });

/** Reads a line without echoing it (passphrases and keys). */
function readHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    process.stderr.write(question);
    const stdin = process.stdin;
    let value = '';
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') process.exit(130); // Ctrl-C
        value = ch === '\u007f' || ch === '\b' ? value.slice(0, -1) : value + ch;
      }
    };
    stdin.on('data', onData);
  });
}

const io: CliIo = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  interactive: Boolean(process.stdin.isTTY) && process.env.CI !== 'true',
  async prompt(question, options) {
    if (options?.secret) return readHidden(question);
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return await rl.question(question);
    } finally {
      rl.close();
    }
  },
  async readStdin() {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  },
  async openUrl(url) {
    const [command, args] =
      process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : process.platform === 'darwin'
          ? ['open', [url]]
          : ['xdg-open', [url]];
    spawn(command as string, args as string[], { stdio: 'ignore', detached: true }).unref();
  },
};

const dir = configDir();
mkdirSync(dir, { recursive: true, mode: 0o700 });
let dbPromise: Promise<ClientDb> | undefined;

/**
 * The client migrations: the repo's folder when running from source, otherwise (a compiled binary) the embedded
 * copy, written next to the database. Rewritten on every start, so an update brings its new migrations.
 */
function migrationsFolder(): string {
  if (existsSync(join(clientMigrationsDir, 'meta', '_journal.json'))) return clientMigrationsDir;
  const folder = join(dir, 'migrations');
  mkdirSync(join(folder, 'meta'), { recursive: true });
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(MIGRATION_JOURNAL));
  for (const [name, sql] of Object.entries(MIGRATION_FILES)) writeFileSync(join(folder, name), sql);
  return folder;
}

async function openDb(): Promise<ClientDb> {
  const { Database } = (await import('bun:sqlite' as string)) as {
    Database: new (path: string) => { run(sql: string): void };
  };
  const { drizzle } = (await import('drizzle-orm/bun-sqlite' as string)) as {
    drizzle: (db: unknown, o: object) => ClientDb;
  };
  const { migrate } = (await import('drizzle-orm/bun-sqlite/migrator' as string)) as {
    migrate: (db: ClientDb, o: object) => void;
  };
  const sqlite = new Database(join(dir, 'codefree.db'));
  sqlite.run('PRAGMA journal_mode = WAL');
  sqlite.run('PRAGMA foreign_keys = ON');
  const db = drizzle(sqlite, { schema: clientSchema });
  migrate(db, { migrationsFolder: migrationsFolder() });
  return db;
}

const pidFile = join(dir, 'gateway.pid');

const services: Services = {
  io,
  env: process.env,
  fetch: globalThis.fetch,
  secrets: await chooseSecretStore({ platform: process.platform, exec, filePath: join(dir, 'secrets.json') }),
  db: () => {
    dbPromise ??= openDb();
    return dbPromise;
  },
  clock: systemClock,
  version: VERSION,
  platform: process.platform,
  home: homedir(),
  cwd: process.cwd(),
  // serve --stdio: one JSON message per line each way.
  stdio: {
    get lines() {
      return readLines(process.stdin);
    },
    write: (text) => process.stdout.write(text),
  },
  // From source: bun + this script. Compiled: the binary itself.
  selfCommand: process.argv[1]?.endsWith('.ts') ? [process.execPath, process.argv[1]] : [process.execPath],
  exec,
  // Bun's WebSocket takes headers, which carry the session to the live hub.
  openSocket: (url, headers) => new WebSocket(url, { headers } as never) as never,
  spawn: (command, args, env) =>
    new Promise((resolve) => {
      // Tools installed through npm are .cmd shims on Windows, which need a shell to start.
      const child = spawn(command, args, {
        stdio: 'inherit',
        env: { ...process.env, ...env },
        shell: process.platform === 'win32',
      });
      child.on('error', () => resolve(127));
      child.on('exit', (code) => resolve(code ?? 1));
    }),
};

const gatewayHost: GatewayHost = {
  async start({ port, background }) {
    if (background) {
      const [command, ...prefix] = services.selfCommand as [string, ...string[]];
      const child = spawn(command, [...prefix, 'gateway', 'start', '--port', String(port)], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      writeFileSync(pidFile, String(child.pid));
      return { pid: child.pid ?? 0, port };
    }
    const gateway = await createLocalGateway(services, { port });
    const server = Bun.serve({ hostname: '127.0.0.1', port, fetch: gateway.handler });
    writeFileSync(pidFile, String(process.pid));
    const timer = setInterval(() => void gateway.saveHealth(), 5 * 60_000);
    // Signed in: keys added on other devices reach this gateway within seconds.
    const live = await startLiveSync(services, await resolveServer(services, parseArgs([])), gateway.reload);
    const shutdown = async () => {
      clearInterval(timer);
      live?.stop();
      await gateway.saveHealth();
      gateway.close();
      server.stop();
      rmSync(pidFile, { force: true });
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    io.err(`Gateway listening on http://127.0.0.1:${port} (Ctrl-C to stop).`);
    await new Promise(() => {}); // serve until stopped
    return { port };
  },
  async stop() {
    try {
      const pid = Number(readFileSync(pidFile, 'utf8'));
      process.kill(pid);
      rmSync(pidFile, { force: true });
      return true;
    } catch {
      return false;
    }
  },
};
services.gatewayHost = gatewayHost;

process.exitCode = await runCli(process.argv.slice(2), services);
