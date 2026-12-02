// SPDX-License-Identifier: Apache-2.0
// The local gateway as the CLI runs it: tool tokens from local_token, routes from the projection, route health
// persisted in router_state, one usage row per attempt. `codefree gateway start` binds it; `chat` calls it in-process.
// It reads the account's settings on demand, never while idle (ADR-042): when a request names a model or profile it
// doesn't know, or a provider rejects a key (at most every 5 minutes), and every 6 hours while it's in use.
import { type Catalog, catalogProvider } from '@codefree/catalog';
import { toBase64Url } from '@codefree/crypto';
import { clientSchema as c } from '@codefree/db/client';
import {
  createResolver,
  type HealthSnapshot,
  MemoryHealthStore,
  type ResolverData,
} from '@codefree/gateway-core';
import {
  createGateway,
  errorResponse,
  GatewayError,
  type LocalControl,
  type TokenStore,
} from '@codefree/gateway-core/server';
import { eq, like } from 'drizzle-orm';
import { keepPrompts, pruneLog } from './analytics.js';
import { parseArgs } from './args.js';
import { loadCliCatalog } from './catalog.js';
import { sessionToken } from './commands/common.js';
import { addMark, watchingFetch } from './free-marks.js';
import { loadLocalKeys } from './local-key.js';
import { CliMcpHub } from './mcp/hub.js';
import { loadResolverData } from './resolver-data.js';
import type { Services } from './services.js';
import { cachedSettings, pullSettings } from './settings-sync.js';
import { uploadUsageIfDue } from './usage-upload.js';

/** Requests that reach a provider: the ones a missing model or a stale key can fail. */
const MODEL_PATHS = /^\/v1\/(?:chat\/completions|completions|responses|messages|embeddings|images\/|audio\/)/;
/** How often a failing request may read the settings, and how often a gateway in use reads them anyway. */
export const ON_DEMAND_EVERY_MS = 5 * 60_000;
export const IN_USE_EVERY_MS = 6 * 60 * 60_000;

export const DEFAULT_GATEWAY_PORT = 4141;
const HEALTH_ROW = 'health';

/** The admin token for /local/*, made once and kept with the other secrets. */
export async function gatewayAdminToken(services: Services): Promise<string> {
  const existing = await services.secrets.get('gateway-admin');
  if (existing) return existing;
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  await services.secrets.set('gateway-admin', token);
  return token;
}

export interface LocalGateway {
  handler: (request: Request) => Promise<Response>;
  adminToken: string;
  port: number;
  /** Writes route health to the database (on shutdown and every few minutes). */
  saveHealth(): Promise<void>;
  /** Reads connections, keys and profiles again (after a sync brought changes). */
  reload(): Promise<void>;
  /** Stops the MCP servers it started. */
  close(): void;
}

export async function createLocalGateway(
  services: Services,
  options: {
    port?: number;
    tokens?: TokenStore;
    /** A long-running gateway (`gateway start`) uploads the day's usage on its first request each day (ADR-043). */
    uploadUsage?: boolean;
  } = {},
): Promise<LocalGateway> {
  const db = await services.db();
  const port = options.port ?? DEFAULT_GATEWAY_PORT;
  const adminToken = await gatewayAdminToken(services);
  const now = () => services.clock.now();

  // The catalog says which models are free (ADR-045), so the gateway loads it: the copy kept here, refreshed at most
  // daily, or the last good one when the server can't be reached.
  let lastCatalog: Catalog | null = null;
  const catalog = async () =>
    (lastCatalog = (await loadCliCatalog(services, { positionals: [], flags: new Map() })).catalog);
  let data: ResolverData = await loadResolverData(db, await loadLocalKeys(services), await catalog());
  let hasCaps = false;
  let capsReload = false;
  // Prompt text goes in the request log only when this device keeps it (analytics.ts); read again on each reload.
  let prompts = false;
  const reload = async () => {
    data = await loadResolverData(db, await loadLocalKeys(services), await catalog());
    hasCaps = (await cachedSettings(db)).settings.connections.some((x) => x.caps);
    prompts = await keepPrompts(services);
  };
  // The request log keeps 90 days: rows older go on the first request, then once a day.
  let pruned = 0;
  await reload();
  // Provider answers that leave free-list marks (free-marks.ts): a paid-plan answer hides that model at once.
  const providerFetch = watchingFetch(
    services.fetch,
    (url) => {
      const conn = data.connections.find((x) => url.startsWith(x.endpoint.baseUrl));
      if (!conn) return undefined;
      const rule = catalogProvider(lastCatalog, conn.provider)?.free;
      return { connectionId: conn.id, ...(rule ? { rule } : {}) };
    },
    // Saved before the gateway sees the answer, so the next request already skips a model that needs a paid plan.
    async (mark) => {
      if ((await addMark(db, mark)) && mark.op === 'mark_paid_model') await reload();
    },
    () => new Date(now()).toISOString().slice(0, 10),
  );

  const health = new MemoryHealthStore();
  const [saved] = await db.select().from(c.routerState).where(eq(c.routerState.id, HEALTH_ROW));
  if (saved) {
    try {
      health.restore(saved.snapshot as HealthSnapshot, now());
    } catch {
      // An older snapshot format: start fresh.
    }
  }
  const saveHealth = async () => {
    const row = { id: HEALTH_ROW, snapshot: health.snapshot(now()), savedAt: now() };
    await db.insert(c.routerState).values(row).onConflictDoUpdate({ target: c.routerState.id, set: row });
  };

  const tokens: TokenStore = options.tokens ?? {
    lookup: async (hash) => {
      const [row] = await db.select().from(c.localToken).where(eq(c.localToken.hash, hash));
      return row
        ? {
            tool: row.tool,
            profile: row.profile,
            scopes: row.scopes,
            expiresAt: row.expiresAt,
            revokedAt: row.revokedAt,
          }
        : undefined;
    },
    touch: async (hash, at) => {
      await db.update(c.localToken).set({ lastUsedAt: at }).where(eq(c.localToken.hash, hash));
    },
  };

  const local: LocalControl = {
    status: async () => ({
      version: services.version,
      port,
      connections: data.connections.length,
      profiles: data.profiles.length,
    }),
    reload,
    listTokens: async () =>
      (await db.select().from(c.localToken)).map((t) => ({
        id: t.hash.slice(0, 12),
        tool: t.tool,
        profile: t.profile,
        revoked: t.revokedAt !== null,
      })),
    revokeToken: async (id) =>
      (
        await db
          .update(c.localToken)
          .set({ revokedAt: now() })
          .where(like(c.localToken.hash, `${id}%`))
          .returning({ h: c.localToken.hash })
      ).length === 1,
  };

  // /mcp: Codefree's own tools, and the MCP servers this device approved (ADR-027).
  const mcp = new CliMcpHub(services);
  // Set when a provider rejects a key during a request: the settings may hold a newer one.
  let keyRejected = false;
  const inner = createGateway({
    port,
    adminToken,
    tokens,
    mcp: { hub: mcp, version: services.version },
    resolver: createResolver(() => data),
    health,
    local,
    now,
    fetch: providerFetch,
    usage: {
      keepPrompts: () => prompts,
      record: async (entry) => {
        if (entry.errorKind === 'auth') keyRejected = true;
        // A key with a monthly cap may have reached it with this request: the routes are read again after it's logged.
        capsReload = hasCaps;
        await db.insert(c.usageLog).values({
          at: entry.at,
          tool: entry.tool,
          provider: entry.provider,
          keyId: entry.keyId ?? null,
          model: entry.model,
          inputTokens: entry.inputTokens ?? null,
          outputTokens: entry.outputTokens ?? null,
          latencyMs: entry.latencyMs,
          ttftMs: entry.ttftMs ?? null,
          errorKind: entry.errorKind ?? null,
          requested: entry.requested ?? null,
          error: entry.error ?? null,
          route: entry.route ?? null,
          status: entry.status ?? null,
          prompt: prompts ? (entry.prompt ?? null) : null,
        });
        if (now() - pruned > 86_400_000) {
          pruned = now();
          await pruneLog(services);
        }
        if (capsReload) {
          capsReload = false;
          await reload();
        }
      },
    },
  });
  const ctx = { services, args: parseArgs([]) };
  /** Reads the account's settings; true if they changed (the routes are reloaded then). */
  const refresh = async (): Promise<boolean> => {
    const result = await pullSettings(ctx, { force: true }).catch(() => 'failed');
    if (result !== 'pulled') return false;
    await reload();
    return true;
  };
  let lastOnDemand = 0;
  // One upload at a time: requests that arrive meanwhile don't start another.
  let uploading: Promise<unknown> | undefined;
  const handler = async (request: Request): Promise<Response> => {
    // Signed out, the gateway answers nothing (ADR-049): sign in again, and it serves as before.
    const signedIn = Boolean(await sessionToken(services));
    if (!signedIn)
      return errorResponse(
        'plain',
        new GatewayError('authentication', 'Codefree is signed out. Run `codefree login`, then try again.'),
      );
    if (!MODEL_PATHS.test(new URL(request.url).pathname)) return inner(request);
    if (now() - (await cachedSettings(db)).pulledAt > IN_USE_EVERY_MS) void refresh();
    if (options.uploadUsage && !uploading)
      uploading = uploadUsageIfDue(ctx)
        .catch(() => undefined)
        .finally(() => {
          uploading = undefined;
        });
    const again = request.clone();
    keyRejected = false;
    const res = await inner(request);
    // An unknown model or profile, or a key the provider refused: maybe another device just changed it.
    const stale = res.status === 404 || (res.status >= 400 && keyRejected);
    if (!stale || now() - lastOnDemand < ON_DEMAND_EVERY_MS) return res;
    lastOnDemand = now();
    return (await refresh()) ? inner(again) : res;
  };
  return { handler, adminToken, port, saveHealth, reload, close: () => mcp.close() };
}
