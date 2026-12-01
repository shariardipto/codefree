// SPDX-License-Identifier: Apache-2.0
// Today's numbers for the desktop tray and `codefree apikey` (ADR-050; doc/07-clients.md, desktop):
//   - todayStats: this machine's requests, failures, tokens and last model since midnight UTC, from its usage log
//   - localApiKey: one gateway key for the user's apps, kept sealed on this machine so it can be shown again, and
//     replaced on request (the old one stops working at once)
import { clientSchema as c } from '@codefree/db/client';
import { generateToolToken, hashToken } from '@codefree/gateway-core/server';
import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import { DEFAULT_GATEWAY_PORT } from './gateway-runtime.js';
import { getMeta, setMeta } from './local.js';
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
