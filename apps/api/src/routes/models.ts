// SPDX-License-Identifier: Apache-2.0
// The server lists a provider's models with the user's key (ADR-047). REVIEW AREA: it opens keys.
//   - When a key is saved (PUT /api/v1/keys/:ref, in the same request), and on POST /api/v1/models/refresh: one
//     connection, or up to five whose list is over a day old.
//   - It calls only the free list's model-list address for that provider, with a 5-second timeout, a 2 MB cap and no
//     redirect. It never makes an AI call with a key, and never logs or returns one.
//   - It keeps the free ids (the catalog's word, else the free rule) in `model_list`, beside the settings document, and
//     a failure's reason without the key.
import { type FreeList, type FreeListProvider, freeIdsOf, modelIdsIn } from '@codefree/catalog';
import { openSecret } from '@codefree/crypto';
import { serverSchema as s } from '@codefree/db';
import type { Settings } from '@codefree/sync';
import { and, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { type AppContext, type AppEnv, jsonBody, limitWrites, nowOf, requireCaller } from '../http.js';

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 2 * 1024 * 1024;
const DAY_MS = 86_400_000;
/** Connections one refresh lists at most: each is one outbound request (Workers Free: 50 a request). */
const REFRESH_AT_MOST = 5;

export interface ListResult {
  models: string[];
  error?: string;
}

/** The provider's model-list address for a connection, or null when the server mustn't call it. */
function listUrl(entry: FreeListProvider, baseUrl: string | undefined): URL | null {
  let base = entry.base_url;
  if (entry.base_url_params?.length) {
    // A URL with the user's own values (an account id): only on the free list's own host.
    if (!baseUrl) return null;
    const template = new URL(entry.base_url.replace(/\{[^}]+\}/g, 'x'));
    const given = new URL(baseUrl);
    if (given.protocol !== 'https:' || given.host !== template.host) return null;
    base = baseUrl;
  }
  return new URL(`${base.replace(/\/+$/, '')}/models`);
}

/** The body as text, or an error when it passes the cap. */
async function cappedText(res: Response): Promise<string | { error: string }> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return { error: 'The model list is larger than 2 MB.' };
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Lists one provider's models with a key and keeps the free ones. The key never leaves this function. */
export async function listFreeModels(
  entry: FreeListProvider,
  baseUrl: string | undefined,
  key: string | undefined,
  fetchFn: typeof fetch,
): Promise<ListResult> {
  const url = listUrl(entry, baseUrl);
  if (!url) return { models: [], error: "This connection's address isn't one the server lists." };
  const headers = new Headers({ accept: 'application/json' });
  if (key && entry.auth.type === 'bearer') headers.set('authorization', `Bearer ${key}`);
  if (key && entry.auth.type === 'header' && entry.auth.name) headers.set(entry.auth.name, key);
  if (key && entry.auth.type === 'query' && entry.auth.name) url.searchParams.set(entry.auth.name, key);
  let res: Response;
  try {
    res = await fetchFn(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      models: [],
      error: timedOut ? 'The provider took over 5 seconds.' : "The provider couldn't be reached.",
    };
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    return { models: [], error: `The provider redirected the model list (HTTP ${res.status}).` };
  }
  if (!res.ok) {
    await res.body?.cancel();
    const why = res.status === 401 || res.status === 403 ? 'the key was refused' : `HTTP ${res.status}`;
    return { models: [], error: `The provider didn't list its models: ${why}.` };
  }
  const text = await cappedText(res);
  if (typeof text !== 'string') return { models: [], ...text };
  return { models: freeIdsOf(entry, modelIdsIn(text)) };
}

/** Saves a connection's list. */
async function saveList(c: AppContext, userId: string, connectionId: string, result: ListResult) {
  const row = {
    userId,
    connectionId,
    models: JSON.stringify(result.models),
    error: result.error ?? null,
    listedAt: nowOf(c),
  };
  await c.var.deps.db
    .insert(s.modelList)
    .values(row)
    .onConflictDoUpdate({ target: [s.modelList.userId, s.modelList.connectionId], set: row });
}

async function freeListOf(c: AppContext): Promise<FreeList | null> {
  return (await c.var.deps.freeList?.().catch(() => null)) ?? null;
}

/**
 * Lists a connection's models with this key, if its provider is on the free list, and saves the result. Called when a
 * key is saved; a failure is saved as the list's error and never fails the save. True when a list was saved.
 */
export async function listOnKeySave(
  c: AppContext,
  userId: string,
  settings: Settings,
  connectionId: string,
  key: string | undefined,
): Promise<boolean> {
  const connection = settings.connections.find((x) => x.id === connectionId);
  const list = connection ? await freeListOf(c) : null;
  const entry = list?.providers.find((p) => p.id === connection?.provider);
  if (!connection || !entry) return false;
  const result = await listFreeModels(entry, connection.base_url, key, c.var.deps.fetch ?? fetch);
  await saveList(c, userId, connectionId, result);
  return true;
}

/** Every saved list of a user's, for the settings reply. */
export async function listsOf(
  c: AppContext,
  userId: string,
): Promise<Record<string, { models: string[]; error?: string; listed_at: number }>> {
  const rows = await c.var.deps.db.select().from(s.modelList).where(eq(s.modelList.userId, userId));
  return Object.fromEntries(
    rows.map((r) => [
      r.connectionId,
      {
        models: JSON.parse(r.models) as string[],
        ...(r.error ? { error: r.error } : {}),
        listed_at: r.listedAt,
      },
    ]),
  );
}

export function modelRoutes(
  app: Hono<AppEnv>,
  helpers: {
    readSettings(c: AppContext, userId: string): Promise<Settings>;
    bumpVersion(c: AppContext, userId: string): Promise<number>;
  },
) {
  app.post('/api/v1/models/refresh', async (c) => {
    const caller = await requireCaller(c);
    const userId = caller.user.id;
    await limitWrites(c, userId);
    const { connection: only } = await jsonBody(
      c,
      z.object({ connection: z.string().min(1).max(40).optional() }),
    );
    const settings = await helpers.readSettings(c, userId);
    const list = await freeListOf(c);
    if (!list) return c.json({ refreshed: [] });
    const lists = await listsOf(c, userId);
    const now = nowOf(c);
    const targets = settings.connections
      .filter((x) => (only ? x.id === only : now - (lists[x.id]?.listed_at ?? 0) > DAY_MS))
      .filter((x) => list.providers.some((p) => p.id === x.provider))
      .slice(0, REFRESH_AT_MOST);
    const keyring = await c.var.deps.keyring;
    const refreshed: string[] = [];
    for (const connection of targets) {
      const entry = list.providers.find((p) => p.id === connection.provider) as FreeListProvider;
      const [row] = await c.var.deps.db
        .select()
        .from(s.providerKey)
        .where(and(eq(s.providerKey.userId, userId), eq(s.providerKey.ref, connection.id)));
      if (!row && !entry.free.keyless && entry.auth.type !== 'none') continue;
      const key =
        row && keyring ? await openSecret(keyring, row.sealed, { userId, ref: connection.id }) : undefined;
      const result = await listFreeModels(entry, connection.base_url, key, c.var.deps.fetch ?? fetch);
      await saveList(c, userId, connection.id, result);
      refreshed.push(connection.id);
    }
    const version = refreshed.length > 0 ? await helpers.bumpVersion(c, userId) : undefined;
    return c.json({ refreshed, ...(version !== undefined ? { version: String(version) } : {}) });
  });
}

/** Connections one settings write lists at most (each is one outbound request and some CPU). */
const NEW_AT_MOST = 3;

/**
 * Lists the models of connections a settings write adds (ADR-047). Clients save a key before the connection that uses
 * it, so the key save can't list a new connection: the write that adds it does, in the same request.
 */
export async function listNewConnections(c: AppContext, userId: string, settings: Settings): Promise<void> {
  const list = await freeListOf(c);
  if (!list) return;
  const listed = await listsOf(c, userId);
  const fresh = settings.connections
    .filter((x) => !listed[x.id] && list.providers.some((p) => p.id === x.provider))
    .slice(0, NEW_AT_MOST);
  if (fresh.length === 0) return;
  const keyring = await c.var.deps.keyring;
  for (const connection of fresh) {
    const entry = list.providers.find((p) => p.id === connection.provider) as FreeListProvider;
    const [row] = await c.var.deps.db
      .select()
      .from(s.providerKey)
      .where(and(eq(s.providerKey.userId, userId), eq(s.providerKey.ref, connection.id)));
    if (!row && !entry.free.keyless && entry.auth.type !== 'none') continue;
    const key =
      row && keyring ? await openSecret(keyring, row.sealed, { userId, ref: connection.id }) : undefined;
    await saveList(
      c,
      userId,
      connection.id,
      await listFreeModels(entry, connection.base_url, key, c.var.deps.fetch ?? fetch),
    );
  }
}
