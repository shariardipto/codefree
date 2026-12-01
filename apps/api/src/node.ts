// SPDX-License-Identifier: Apache-2.0
// Node/Docker dependencies: SQLite file (WAL, foreign keys on), migrations applied on start (doc/08).

import { authenticate, CLIENT_IP_HEADER, createAuth, type OAuthApp } from '@codefree/auth';
import { parseKeyring } from '@codefree/crypto';
import { serverSchema } from '@codefree/db';
import { serverMigrationsDir } from '@codefree/db/node';
import { type LiveHub, MemoryRateLimiter, systemClock } from '@codefree/platform';
import type { LiveIdentity } from '@codefree/platform/node';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { AppDeps } from './app.js';

export interface NodeConfig {
  dbPath: string;
  /** Defaults to packages/db/migrations/server; the Docker image sets CODEFREE_MIGRATIONS. */
  migrationsDir?: string | undefined;
  secret: string;
  baseURL: string;
  google?: OAuthApp | undefined;
  github?: OAuthApp | undefined;
  now?: () => number;
  /** The in-process live hub (NodeLiveHub); without one, /sync/live answers that it isn't available. */
  liveHub?: LiveHub | undefined;
  /** KEY_ENCRYPTION_KEY (ADR-041); without it, keys can't be stored. */
  keyEncryptionKey?: string | undefined;
}

export function createNodeDeps(config: NodeConfig): AppDeps & { close(): void } {
  const sqlite = new Database(config.dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON'); // SQLite leaves foreign keys off by default.
  const db = drizzle(sqlite, { schema: serverSchema });
  migrate(db, { migrationsFolder: config.migrationsDir ?? serverMigrationsDir });
  return {
    db,
    auth: createAuth({
      db,
      secret: config.secret,
      baseURL: config.baseURL,
      google: config.google,
      github: config.github,
      // entry.node.ts sets this from the socket or the operator's proxy header, after dropping any client copy.
      clientIpHeader: CLIENT_IP_HEADER,
    }),
    // One process, so an in-memory limiter is exact here.
    rateLimiter: new MemoryRateLimiter(config.now ? { now: config.now } : systemClock),
    ...(config.now ? { now: config.now } : {}),
    ...(config.liveHub ? { liveHub: config.liveHub } : {}),
    ...(config.keyEncryptionKey ? { keyring: parseKeyring(config.keyEncryptionKey) } : {}),
    close: () => sqlite.close(),
  };
}

/** Who a live-socket upgrade belongs to: the same session check and `sync` permission as the HTTP route. */
export function liveIdentity(deps: AppDeps): (request: Request) => Promise<LiveIdentity | null> {
  return async (request) => {
    const caller = await authenticate(deps.auth, deps.db, request.headers);
    if (!caller || caller.user.blocked || !caller.permissions.has('sync')) return null;
    return { userId: caller.user.id, deviceId: caller.device?.id ?? caller.session.id };
  };
}
