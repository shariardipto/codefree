// SPDX-License-Identifier: Apache-2.0
// Today's numbers for the desktop tray and `codefree apikey` (ADR-050; doc/07-clients.md, desktop):
//   - todayStats: this machine's requests, failures, tokens and last model since midnight UTC, from its usage log
//   - localApiKey: one gateway key for the user's apps, kept sealed on this machine so it can be shown again, and
//     replaced on request (the old one stops working at once)

import { complete } from '@codefree/adapters';
import { clientSchema as c } from '@codefree/db/client';
import { type HealthSnapshot, resolveName } from '@codefree/gateway-core';
import type { Upstream } from '@codefree/gateway-core/server';
import { generateToolToken, hashToken } from '@codefree/gateway-core/server';
import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import { cachedCatalog } from './catalog.js';
import { DEFAULT_GATEWAY_PORT } from './gateway-runtime.js';
import { getMeta, setMeta } from './local.js';
import { loadLocalKeys } from './local-key.js';
import { loadResolverData } from './resolver-data.js';
import type { Services } from './services.js';
import { openLocally, sealLocally } from './settings-sync.js';

export interface TodayStats {
  requests: number;
  failures: number;
  input_tokens: number;
  output_tokens: number;
  /** Successful requests' share, or null before the first request. */
  success_rate: number | null;
  /** `provider/model` of the last request, or null. */
  last_model: string | null;
}

const startOfDay = (time: number) => Date.parse(`${new Date(time).toISOString().slice(0, 10)}T00:00:00Z`);

export async function todayStats(services: Services): Promise<TodayStats> {
  const db = await services.db();
  const rows = await db
    .select()
    .from(c.usageLog)
    .where(gte(c.usageLog.at, startOfDay(services.clock.now())))
    .orderBy(desc(c.usageLog.at));
  const failures = rows.filter((r) => r.errorKind).length;
  const requests = rows.length - failures;
  const last = rows[0];
  return {
    requests,
    failures,
    input_tokens: rows.reduce((n, r) => n + (r.inputTokens ?? 0), 0),
    output_tokens: rows.reduce((n, r) => n + (r.outputTokens ?? 0), 0),
    success_rate: rows.length > 0 ? requests / rows.length : null,
    last_model: last ? `${last.provider}/${last.model}` : null,
  };
}

const API_KEY_REF = 'api-key';
/** The local gateway token's tool name for apps the user points at Codefree themselves. */
export const APPS_TOOL = 'apps';

/** The local API key for apps: the one kept here, or a new one (also when `rotate`, which revokes the old one). */
export async function localApiKey(
  services: Services,
  options: { rotate?: boolean } = {},
): Promise<{ base_url: string; key: string }> {
  const db = await services.db();
  const port = Number(services.env.CODEFREE_GATEWAY_PORT ?? DEFAULT_GATEWAY_PORT);
  const base_url = `http://127.0.0.1:${port}/v1`;
  const kept = await getMeta<string>(db, 'api_key');
  const current = kept && !options.rotate ? await openLocally(services, API_KEY_REF, kept) : undefined;
  if (current) {
    // Still valid: not revoked from `codefree tokens`.
    const [live] = await db
      .select()
      .from(c.localToken)
      .where(and(eq(c.localToken.hash, await hashToken(current)), isNull(c.localToken.revokedAt)));
    if (live) return { base_url, key: current };
  }
  const now = services.clock.now();
  await db
    .update(c.localToken)
    .set({ revokedAt: now })
    .where(and(eq(c.localToken.tool, APPS_TOOL), isNull(c.localToken.revokedAt)));
  const key = generateToolToken();
  await db.insert(c.localToken).values({
    hash: await hashToken(key),
    tool: APPS_TOOL,
    profile: null,
    scopes: ['gateway'],
    createdAt: now,
    expiresAt: null,
  });
  await setMeta(db, 'api_key', (await sealLocally(services, API_KEY_REF, key)).sealed);
  return { base_url, key };
}

export type HealthState = 'healthy' | 'untested' | 'resting' | 'failing' | 'off';

export interface ModelHealth {
  connection: string;
  provider: string;
  model: string;
  state: HealthState;
  /** Resting: until when, and why (a rate limit, a quota, errors). */
  until?: string;
  reason?: string;
  successes: number;
  failures: number;
  ttft_ms?: number;
  tokens_per_second?: number;
}

/**
 * Each free model's health on each key, from the gateway's saved routing state (saved every minute while it runs;
 * ADR-050): resting while a cooldown lasts, failing when failures outweigh successes, healthy after a success,
 * untested before any request, and off when Manual mode has it off.
 */
export async function modelHealth(
  services: Services,
): Promise<{ saved_at: string | null; models: ModelHealth[] }> {
  const db = await services.db();
  const now = services.clock.now();
  const [saved] = await db.select().from(c.routerState).where(eq(c.routerState.id, 'health'));
  const snapshot = (saved?.snapshot ?? null) as HealthSnapshot | null;
  const data = await loadResolverData(db, undefined, await cachedCatalog(services));
  const manual = data.mode?.kind === 'manual' ? data.mode.entries : undefined;
  const models: ModelHealth[] = [];
  for (const conn of data.connections) {
    const keyIds = (await db.select().from(c.credential).where(eq(c.credential.connectionId, conn.id))).map(
      (k) => k.id,
    );
    keyIds.push(`${conn.id}:none`);
    for (const m of conn.models.filter((x) => !x.paid && !x.embedding && !x.media)) {
      const keys = keyIds.map((k) => `${k}/${m.id}`);
      const outcome = keys.map((k) => snapshot?.outcomes[k]).find(Boolean);
      const latency = keys.map((k) => snapshot?.latency[k]).find(Boolean);
      const cooldown = keys.map((k) => snapshot?.cooldowns[k]).find((x) => x !== undefined && x.until > now);
      const successes = Math.round(outcome?.successes ?? 0);
      const failures = Math.round(outcome?.failures ?? 0);
      const off = manual && !manual.some((e) => e.connectionId === conn.id && e.model === m.id && e.on);
      const state: HealthState = off
        ? 'off'
        : cooldown
          ? 'resting'
          : failures > successes && failures > 0
            ? 'failing'
            : successes > 0
              ? 'healthy'
              : 'untested';
      models.push({
        connection: conn.id,
        provider: conn.provider,
        model: m.id,
        state,
        ...(cooldown ? { until: new Date(cooldown.until).toISOString(), reason: cooldown.reason } : {}),
        successes,
        failures,
        ...(latency?.ttftMs ? { ttft_ms: Math.round(latency.ttftMs) } : {}),
        ...(latency?.tokensPerSecond ? { tokens_per_second: Math.round(latency.tokensPerSecond) } : {}),
      });
    }
  }
  return { saved_at: saved ? new Date(saved.savedAt).toISOString() : null, models };
}

/** One short request to a free model from this computer (ADR-050): it uses a little of the free quota. */
export async function testModel(
  services: Services,
  name: string,
  /** One connection's copy of the model (the Models table's Test), else whatever the name resolves to. */
  connectionId?: string,
): Promise<{ ok: boolean; model: string; provider?: string; latency_ms?: number; error?: string }> {
  const db = await services.db();
  const data = await loadResolverData(db, await loadLocalKeys(services), await cachedCatalog(services));
  let upstream: Upstream | undefined;
  try {
    upstream = connectionId
      ? resolveName({ ...data, connections: data.connections.filter((c) => c.id === connectionId) }, name)
          .upstreams[0]
      : resolveName(data, name).upstreams[0];
  } catch (error) {
    return { ok: false, model: name, error: error instanceof Error ? error.message : String(error) };
  }
  if (!upstream) return { ok: false, model: name, error: 'No key can reach this model.' };
  const started = services.clock.now();
  const startedReal = Date.now();
  try {
    await complete(
      upstream.endpoint,
      {
        model: upstream.route.model,
        system: [],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with the word OK.' }] }],
        maxOutputTokens: 16,
        stream: false,
      },
      { ...(await apiKeyOf(upstream)), fetch: services.fetch, signal: AbortSignal.timeout(60_000) },
    );
    return {
      ok: true,
      model: upstream.route.model,
      provider: upstream.route.provider,
      latency_ms: Math.max(services.clock.now() - started, Date.now() - startedReal),
    };
  } catch (error) {
    return {
      ok: false,
      model: upstream.route.model,
      provider: upstream.route.provider,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const apiKeyOf = async (upstream: Upstream): Promise<{ apiKey?: string }> => {
  const key = await upstream.apiKey();
  return key ? { apiKey: key } : {};
};
