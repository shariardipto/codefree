// SPDX-License-Identifier: Apache-2.0
// The settings document and provider keys (ADR-041, ADR-042; doc/08-data-api.md, settings). REVIEW REQUIRED (keys).
//   GET    /api/v1/settings[?keys=1]  the document, its version (ETag) and the keys' hints; If-None-Match answers
//                                     304. With keys=1, a device session (CLI, desktop app, VS Code) gets the keys'
//                                     values too; the website never does
//   PUT    /api/v1/settings           the whole document, with If-Match: the version read. A stale one gets 412
//   PUT    /api/v1/keys/:ref          seals a provider key or an MCP env value (`mcp:<server>:<NAME>`)
//   DELETE /api/v1/keys/:ref
//   POST   /api/v1/models/refresh     lists models with the user's keys again (routes/models.ts; ADR-047)
// A change to a key bumps the document's version too, so one version tells a client whether anything changed. No
// key, sealed or not, is ever logged or put in an error.

import type { Caller } from '@codefree/auth';
import { MAX_SECRET_LENGTH, openSecret, sealSecret, secretHint } from '@codefree/crypto';
import { serverSchema as s } from '@codefree/db';
import { CodefreeError } from '@codefree/shared';
import { checkSettings, emptySettings, type Settings, SettingsError } from '@codefree/sync';
import { and, count, eq, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  type AppContext,
  type AppEnv,
  jsonBody,
  limitPulls,
  limitWrites,
  nowOf,
  requireCaller,
  requireKeyring,
} from '../http.js';
import { listNewConnections, listOnKeySave, listsOf, modelRoutes } from './models.js';

/** A connection id, or one env value of an MCP server. */
const REF = /^(?:[A-Za-z0-9_-]{1,40}|mcp:[a-z0-9][a-z0-9-]{0,31}:[A-Za-z_][A-Za-z0-9_]*)$/;
/** Keys per account: a few per connection is plenty (50 connections, 30 MCP servers). */
export const MAX_KEYS = 100;

/** The CLI, the desktop app and VS Code: never the website (ADR-041). */
const isDevice = (caller: Caller) => caller.kind !== undefined && caller.kind !== 'web';

const etagOf = (version: number, withKeys: boolean) => `"${version}${withKeys ? '-k' : ''}"`;
/** A version from If-Match or If-None-Match: `"3"`, `"3-k"`, `W/"3"` or `3`. */
function versionIn(header: string | undefined): number | undefined {
  const match = header ? /^(?:W\/)?"?(\d{1,12})(?:-k)?"?$/.exec(header.trim()) : null;
  return match ? Number(match[1]) : undefined;
}

/** One statement: bumps the version, creating the row (with an empty document) if there is none. */
async function bumpVersion(c: AppContext, userId: string): Promise<number> {
  const now = nowOf(c);
  const [row] = await c.var.deps.db
    .insert(s.userSettings)
    .values({ userId, document: JSON.stringify(emptySettings()), version: 1, updatedAt: now })
    .onConflictDoUpdate({
      target: s.userSettings.userId,
      set: { version: sql`${s.userSettings.version} + 1`, updatedAt: now },
    })
    .returning({ version: s.userSettings.version });
  return (row as { version: number }).version;
}

function refOf(c: AppContext): string {
  const ref = c.req.param('ref') ?? '';
  if (!REF.test(ref))
    throw new CodefreeError(
      'invalid_request',
      'ref: a connection id, or mcp:<server>:<NAME> for an MCP setting.',
    );
  return ref;
}

/** The user's settings document, or an empty one. */
async function readSettings(c: AppContext, userId: string): Promise<Settings> {
  const [row] = await c.var.deps.db.select().from(s.userSettings).where(eq(s.userSettings.userId, userId));
  return row ? (JSON.parse(row.document) as Settings) : emptySettings();
}

export function settingsRoutes(app: Hono<AppEnv>): void {
  modelRoutes(app, { readSettings, bumpVersion });
  app.get('/api/v1/settings', async (c) => {
    const caller = await requireCaller(c);
    const userId = caller.user.id;
    await limitPulls(c, userId);
    const { db } = c.var.deps;
    const withKeys = c.req.query('keys') === '1' && isDevice(caller);
    const [row] = await db.select().from(s.userSettings).where(eq(s.userSettings.userId, userId));
    const version = row?.version ?? 0;
    const etag = etagOf(version, withKeys);
    c.header('cache-control', 'private, no-store');
    c.header('etag', etag);
    const since = c.req.header('if-none-match');
    if (since && versionIn(since) === version && since.includes('-k') === withKeys) return c.body(null, 304);
    const rows = await db
      .select({ ref: s.providerKey.ref, hint: s.providerKey.hint, sealed: s.providerKey.sealed })
      .from(s.providerKey)
      .where(eq(s.providerKey.userId, userId));
    const keyring = withKeys && rows.length > 0 ? await requireKeyring(c) : undefined;
    const keys = await Promise.all(
      rows.map(async ({ ref, hint, sealed }) => {
        if (!keyring) return { ref, hint };
        // A key sealed under a master key this server no longer has can't be opened: the client asks for it again.
        const value = await openSecret(keyring, sealed, { userId, ref }).catch(() => undefined);
        return value === undefined ? { ref, hint, unreadable: true } : { ref, hint, value };
      }),
    );
    const settings: Settings = row ? (JSON.parse(row.document) as Settings) : emptySettings();
    // The free models each connection's provider listed with its key (ADR-047), kept beside the document.
    return c.json({ settings, version: String(version), keys, lists: await listsOf(c, userId) });
  });

  app.put('/api/v1/settings', async (c) => {
    const caller = await requireCaller(c);
    const userId = caller.user.id;
    await limitWrites(c, userId);
    const expected = versionIn(c.req.header('if-match'));
    if (expected === undefined)
      throw new CodefreeError('invalid_request', 'If-Match: send the version you read (0 for none yet).');
    const body = await jsonBody(c, z.object({ settings: z.unknown() }));
    let settings: Settings;
    try {
      settings = checkSettings(body.settings);
    } catch (error) {
      if (!(error instanceof SettingsError)) throw error;
      throw new CodefreeError(
        error.problem === 'too_large' ? 'item_too_large' : 'invalid_request',
        error.message,
      );
    }
    // A connection this write adds gets its free models listed now, before the version moves (ADR-047).
    await listNewConnections(c, userId, settings);
    const { db } = c.var.deps;
    const now = nowOf(c);
    const document = JSON.stringify(settings);
    let written: Array<{ version: number }>;
    if (expected === 0) {
      written = await db
        .insert(s.userSettings)
        .values({ userId, document, version: 1, updatedAt: now })
        .onConflictDoNothing()
        .returning({ version: s.userSettings.version });
    } else {
      written = await db
        .update(s.userSettings)
        .set({ document, version: sql`${s.userSettings.version} + 1`, updatedAt: now })
        .where(and(eq(s.userSettings.userId, userId), eq(s.userSettings.version, expected)))
        .returning({ version: s.userSettings.version });
    }
    const version = written[0]?.version;
    if (version === undefined)
      throw new CodefreeError(
        'version_conflict',
        'Your settings changed elsewhere. Read them again, then save.',
      );
    c.header('etag', etagOf(version, false));
    return c.json({ version: String(version) });
  });

  app.put('/api/v1/keys/:ref', async (c) => {
    const caller = await requireCaller(c);
    const userId = caller.user.id;
    await limitWrites(c, userId);
    const ref = refOf(c);
    const { key } = await jsonBody(c, z.object({ key: z.string().trim().min(1).max(MAX_SECRET_LENGTH) }));
    const keyring = await requireKeyring(c);
    const { db } = c.var.deps;
    const where = and(eq(s.providerKey.userId, userId), eq(s.providerKey.ref, ref));
    const [existing] = await db.select({ ref: s.providerKey.ref }).from(s.providerKey).where(where);
    if (!existing) {
      const [held] = await db
        .select({ n: count() })
        .from(s.providerKey)
        .where(eq(s.providerKey.userId, userId));
      if ((held?.n ?? 0) >= MAX_KEYS)
        throw new CodefreeError(
          'quota_exceeded',
          `An account holds ${MAX_KEYS} keys at most. Remove one first.`,
        );
    }
    const row = {
      userId,
      ref,
      sealed: await sealSecret(keyring, key, { userId, ref }),
      hint: secretHint(key),
      updatedAt: nowOf(c),
    };
    await db
      .insert(s.providerKey)
      .values(row)
      .onConflictDoUpdate({ target: [s.providerKey.userId, s.providerKey.ref], set: row });
    // In the same request, the provider lists its models with this key, and the free ones are kept (ADR-047).
    if (!ref.startsWith('mcp:')) await listOnKeySave(c, userId, await readSettings(c, userId), ref, key);
    const version = await bumpVersion(c, userId);
    return c.json({ ref, hint: row.hint, version: String(version) });
  });

  app.delete('/api/v1/keys/:ref', async (c) => {
    const caller = await requireCaller(c);
    const userId = caller.user.id;
    await limitWrites(c, userId);
    const ref = refOf(c);
    const removed = await c.var.deps.db
      .delete(s.providerKey)
      .where(and(eq(s.providerKey.userId, userId), eq(s.providerKey.ref, ref)))
      .returning({ ref: s.providerKey.ref });
    if (removed.length === 0) throw new CodefreeError('not_found', `No key ${ref}.`);
    const version = await bumpVersion(c, userId);
    return c.json({ removed: ref, version: String(version) });
  });
}
