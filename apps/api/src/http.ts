// SPDX-License-Identifier: Apache-2.0
// What every route shares: dependencies, the caller check, JSON bodies, rate limits and the audit log.
import {
  type Auth,
  authenticate,
  type Caller,
  LAST_SEEN_INTERVAL_MS,
  type Permission,
  touchDevice,
} from '@codefree/auth';
import type { FreeList } from '@codefree/catalog';
import type { Keyring } from '@codefree/crypto';
import { type ServerDb, serverSchema as s } from '@codefree/db';
import type { RateLimiter } from '@codefree/platform';
import { CodefreeError, DEFAULT_QUOTAS } from '@codefree/shared';
import type { Context } from 'hono';
import type { z } from 'zod';

export interface AppDeps {
  auth: Auth;
  db: ServerDb;
  /** Burst limits for reads and writes: the Workers binding when hosted, in memory in Docker. */
  rateLimiter: RateLimiter;
  /** Provider keys' master keys, from KEY_ENCRYPTION_KEY (ADR-041); parsed once. Absent: keys can't be stored. */
  keyring?: Promise<Keyring> | undefined;
  now?: () => number;
  /** The server's free list (the catalog's `free.json`; ADR-047): which providers' models it lists with a key. */
  freeList?: (() => Promise<FreeList | null>) | undefined;
  /** Outbound requests to providers' model lists: global fetch, or a script in tests. */
  fetch?: typeof fetch | undefined;
}

export type AppEnv = { Bindings: object; Variables: { deps: AppDeps } };
export type AppContext = Context<AppEnv>;

export const nowOf = (c: AppContext): number => (c.var.deps.now ?? Date.now)();

/** The signed-in caller, holding `permission` if one is given. Records device activity at most hourly. */
export async function requireCaller(c: AppContext, permission?: Permission): Promise<Caller> {
  const { auth, db } = c.var.deps;
  const caller = await authenticate(auth, db, c.req.raw.headers);
  if (!caller) throw new CodefreeError('unauthorized', 'Sign in first.');
  if (caller.user.blocked) throw new CodefreeError('forbidden', 'This account is blocked.');
  if (permission && !caller.permissions.has(permission)) {
    throw new CodefreeError('forbidden', 'Only a web session can do this. Use the Codefree web app.');
  }
  const now = nowOf(c);
  if (caller.device && caller.device.lastSeenAt < now - LAST_SEEN_INTERVAL_MS) {
    await touchDevice(db, caller.device.id, now);
  }
  return caller;
}

/** Parses a JSON body; a failure names the field (doc/08, errors). */
export async function jsonBody<T extends z.ZodType>(c: AppContext, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new CodefreeError('invalid_request', 'The body must be JSON.');
  }
  return parsed(schema, raw);
}

export function parsed<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path.join('.') || 'body';
    throw new CodefreeError('invalid_request', `${field}: ${issue?.message ?? 'invalid'}`);
  }
  return result.data;
}

/** Reads (the app start, settings): a per-user burst limit (doc/05, quotas; Q4). */
export const PULL_WINDOW_SECONDS = 60;

export async function limitPulls(c: AppContext, userId: string): Promise<void> {
  const result = await c.var.deps.rateLimiter.hit(
    `pull:${userId}`,
    DEFAULT_QUOTAS.pullsPerUserPerMinute,
    PULL_WINDOW_SECONDS,
  );
  if (!result.allowed) {
    throw new CodefreeError('rate_limited', 'Too many requests. Wait a moment.', {
      retryAfter: Math.max(1, result.retryAfterSeconds),
    });
  }
}

/** Settings and key writes: the same per-user burst limit as reads, counted apart. */
export async function limitWrites(c: AppContext, userId: string): Promise<void> {
  const result = await c.var.deps.rateLimiter.hit(
    `write:${userId}`,
    DEFAULT_QUOTAS.pullsPerUserPerMinute,
    PULL_WINDOW_SECONDS,
  );
  if (!result.allowed) {
    throw new CodefreeError('rate_limited', 'Too many changes at once. Wait a moment.', {
      retryAfter: Math.max(1, result.retryAfterSeconds),
    });
  }
}

/** The keyring, or 503 when KEY_ENCRYPTION_KEY isn't set up (or is malformed: the message never shows it). */
export async function requireKeyring(c: AppContext): Promise<Keyring> {
  const keyring = await c.var.deps.keyring?.catch(() => undefined);
  if (!keyring)
    throw new CodefreeError(
      'unavailable',
      "This server can't store provider keys yet: KEY_ENCRYPTION_KEY isn't set up.",
    );
  return keyring;
}

export type AuditAction = 'device.rename' | 'device.revoke';

/** One audit row (doc/08: kept 90 days, never secrets). */
export function auditQuery(
  db: ServerDb,
  entry: { userId: string; action: AuditAction; deviceId?: string | undefined; meta?: object; now: number },
) {
  return db.insert(s.auditLog).values({
    id: crypto.randomUUID(),
    userId: entry.userId,
    action: entry.action,
    deviceId: entry.deviceId ?? null,
    createdAt: entry.now,
    meta: entry.meta ?? null,
  });
}
