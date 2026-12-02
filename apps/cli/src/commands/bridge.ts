// SPDX-License-Identifier: Apache-2.0
// `codefree bridge --stdio`: the desktop app's account API calls, made with this CLI's session (doc/07-clients.md,
// desktop; doc/05-accounts-sync.md: ACP and the desktop reuse the CLI session). REVIEW REQUIRED (session code).
// The token never leaves this process: the app sends a request and gets the answer. Only the account API
// (/api/v1/*) is reachable, on this CLI's server. Signed out, the answer is 401 without asking the server.
// After the app changes the settings, the CLI reads them and a gateway running here reloads (ADR-042).
// One JSON object per line each way:
//   {"id":1,"kind":"session"}                                   → {"id":1,"signedIn":true,"server":"https://…"}
//   {"id":2,"kind":"api","method":"GET","path":"/api/v1/bootstrap"}
//                                                               → {"id":2,"status":200,"headers":{…},"body":"…"}
//   {"id":3,"kind":"gateway"}                                   → {"id":3,"url":"http://127.0.0.1:4141/v1","token":"cfk_…"}
//   {"id":4,"kind":"catalog"}                                   → {"id":4,"body":"…","signature":"…"} (or no body)
// The gateway token is for the desktop app's main process, which forwards its chat to the local gateway (ADR-040):
// tool `desktop`, the gateway scope only, and a new one replaces the last. The catalog is the signed copy this CLI
// keeps (refreshed at most daily), which the app's pages check again themselves.
import { clientSchema as c } from '@codefree/db/client';
import { generateToolToken, hashToken } from '@codefree/gateway-core/server';
import { and, eq, isNull } from 'drizzle-orm';
import { analytics, isRange, keepPrompts, type LogFilter, requestLog, setKeepPrompts } from '../analytics.js';
import { resolveServer } from '../api.js';
import { has } from '../args.js';
import { signedCatalogCopy } from '../catalog.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { reloadGateway } from '../gateway-reload.js';
import { DEFAULT_GATEWAY_PORT } from '../gateway-runtime.js';
import { knownTools } from '../manifests.js';
import type { Services } from '../services.js';
import { pullSettings } from '../settings-sync.js';
import { configureTool, toolStatus, undoTool } from '../setup/commands.js';
import { localApiKey, modelHealth, testModel, todayStats } from '../stats.js';
import { type Ctx, sessionToken } from './common.js';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const API_PATH = /^\/api\/v1\/[A-Za-z0-9/_.~-]*(\?[^#\s]*)?$/;
/** Larger than any sync push the server takes. */
const MAX_BODY = 16 * 1024 * 1024;
/** The answer headers the page may need. */
const PASSED = ['content-type', 'retry-after', 'etag'];
/** The request headers the page may send: the settings' versions (ADR-042), nothing that could carry a credential. */
const FORWARDED = ['if-match', 'if-none-match'];
const VERSION = /^(?:W\/)?"?[0-9]{1,12}(?:-k)?"?$/;

type Id = string | number | null;

/** The page's If-Match and If-None-Match, when they hold a settings version; everything else is dropped. */
function forwarded(asked: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!asked || typeof asked !== 'object') return out;
  for (const [name, value] of Object.entries(asked as Record<string, unknown>)) {
    const key = name.toLowerCase();
    if (FORWARDED.includes(key) && typeof value === 'string' && VERSION.test(value)) out[key] = value;
  }
  return out;
}

export interface BridgeAnswer {
  id: Id;
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** A gateway token for the desktop app's chat: one at a time, the gateway scope only (doc/07-clients.md, desktop). */
async function desktopGatewayToken(services: Services): Promise<{ url: string; token: string }> {
  const db = await services.db();
  const now = services.clock.now();
  await db
    .update(c.localToken)
    .set({ revokedAt: now })
    .where(and(eq(c.localToken.tool, 'desktop'), isNull(c.localToken.revokedAt)));
  const token = generateToolToken();
  await db.insert(c.localToken).values({
    hash: await hashToken(token),
    tool: 'desktop',
    profile: null,
    scopes: ['gateway'],
    createdAt: now,
    expiresAt: null,
  });
  const port = Number(services.env.CODEFREE_GATEWAY_PORT ?? DEFAULT_GATEWAY_PORT);
  return { url: `http://127.0.0.1:${port}/v1`, token };
}

const refuse = (id: Id, status: number, code: string, message: string): BridgeAnswer => ({
  id,
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ error: { code, message } }),
});

export async function bridge(ctx: Ctx): Promise<void> {
  if (!has(ctx.args, 'stdio')) throw usageError('Usage: codefree bridge --stdio');
  const stdio = ctx.services.stdio;
  if (!stdio) throw new CliError('This build cannot serve over stdio.', ExitCode.error, 'unsupported');
  const { services } = ctx;
  const server = await resolveServer(services, ctx.args);
  const userAgent = `codefree-cli/${services.version} (${services.platform}; desktop)`;
  // Requests are answered as they finish, not in order; the id pairs them.
  const running = new Set<Promise<void>>();
  const track = (task: Promise<void>) => {
    running.add(task);
    void task.finally(() => running.delete(task));
  };
  // Reads the settings after the app changes them, one read at a time: changes that land meanwhile get one more.
  let following = false;
  let again = false;
  const followUp = () => {
    if (following) {
      again = true;
      return;
    }
    following = true;
    track(
      (async () => {
        do {
          again = false;
          await pullSettings(ctx, { force: true }).catch(() => undefined);
        } while (again);
        following = false;
      })(),
    );
  };

  const handle = async (line: string): Promise<object> => {
    let request: Record<string, unknown>;
    try {
      request = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return refuse(null, 400, 'bad_request', 'Not JSON.');
    }
    const id = typeof request.id === 'string' || typeof request.id === 'number' ? request.id : null;
    if (request.kind === 'session') return { id, signedIn: Boolean(await sessionToken(services)), server };
    if (request.kind === 'gateway') return { id, ...(await desktopGatewayToken(services)) };
    // The tray's live numbers and the local API key for apps (stats.ts): signed in only (ADR-049).
    if (
      [
        'stats',
        'apiKey',
        'health',
        'testModel',
        'agents',
        'connectAgent',
        'undoAgent',
        'analytics',
        'logs',
        'logPrompts',
      ].includes(String(request.kind)) &&
      !(await sessionToken(services))
    )
      return refuse(id, 401, 'unauthenticated', 'Sign in with the CLI.');
    if (request.kind === 'stats') return { id, ...(await todayStats(services)) };
    // Each free model's health, and one short test request from this computer (ADR-050).
    if (request.kind === 'health') return { id, ...(await modelHealth(services)) };
    // This computer's analytics and request log, and whether it keeps prompts (analytics.ts; ADR-051).
    if (request.kind === 'analytics')
      return {
        id,
        ...(await analytics(services, isRange(request.range) ? request.range : '24h')),
        prompts: await keepPrompts(services),
      };
    if (request.kind === 'logs') {
      const f = (request.filter ?? {}) as Record<string, unknown>;
      const text = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined);
      const filter: LogFilter = { range: isRange(f.range) ? f.range : '7d' };
      for (const key of ['provider', 'model', 'tool'] as const) {
        const v = text(f[key]);
        if (v) filter[key] = v;
      }
      if (f.status === 'ok' || f.status === 'error') filter.status = f.status;
      if (typeof f.limit === 'number') filter.limit = f.limit;
      return { id, rows: await requestLog(services, filter) };
    }
    if (request.kind === 'logPrompts' && typeof request.on === 'boolean') {
      await setKeepPrompts(services, request.on);
      await reloadGateway(services).catch(() => false);
      return { id, prompts: request.on };
    }
    // The Agents page: each tool's status, and Connect and Undo (setup/commands.ts; ADR-050).
    if (request.kind === 'agents') return { id, tools: await toolStatus(ctx) };
    if (
      (request.kind === 'connectAgent' || request.kind === 'undoAgent') &&
      typeof request.tool === 'string'
    ) {
      const tool = (await knownTools(await services.db())).find((t) => t.id === request.tool);
      if (!tool) return refuse(id, 404, 'not_found', 'No such tool.');
      try {
        return request.kind === 'connectAgent'
          ? { id, ...(await configureTool(ctx, tool)) }
          : { id, ...(await undoTool(ctx, tool.id)) };
      } catch (error) {
        return refuse(id, 400, 'setup_failed', error instanceof Error ? error.message : String(error));
      }
    }
    if (request.kind === 'testModel' && typeof request.model === 'string')
      return {
        id,
        ...(await testModel(
          services,
          request.model,
          typeof request.connection === 'string' ? request.connection : undefined,
        )),
      };
    if (request.kind === 'apiKey')
      return { id, ...(await localApiKey(services, { rotate: request.rotate === true })) };
    if (request.kind === 'catalog')
      return { id, ...((await signedCatalogCopy(services, ctx.args).catch(() => undefined)) ?? {}) };
    const { method, path, body, headers: asked } = request;
    if (
      request.kind !== 'api' ||
      typeof method !== 'string' ||
      !METHODS.has(method) ||
      typeof path !== 'string'
    )
      return refuse(id, 400, 'bad_request', 'Not a bridge request.');
    const url = API_PATH.test(path) && !path.includes('..') ? new URL(path, `${server}/`) : null;
    if (!url || url.origin !== new URL(server).origin)
      return refuse(id, 403, 'not_allowed', 'The desktop app may call only the account API.');
    if (body !== undefined && (typeof body !== 'string' || body.length > MAX_BODY))
      return refuse(id, 400, 'bad_request', 'The body must be JSON text, up to 16 MB.');
    const token = await sessionToken(services);
    if (!token) return refuse(id, 401, 'unauthenticated', 'Sign in with the CLI: run `codefree login`.');
    let res: Response;
    try {
      res = await services.fetch(url.toString(), {
        method,
        headers: {
          ...forwarded(asked),
          'user-agent': userAgent,
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body }),
      });
    } catch {
      return refuse(id, 502, 'network', `Can't reach ${server}.`);
    }
    // The app changed the settings or a key: read them here, so the gateway uses them.
    const changed =
      (method === 'PUT' &&
        (url.pathname === '/api/v1/settings' || url.pathname.startsWith('/api/v1/keys/'))) ||
      (method === 'DELETE' && url.pathname.startsWith('/api/v1/keys/'));
    if (changed && res.ok) followUp();
    const headers: Record<string, string> = {};
    for (const name of PASSED) {
      const value = res.headers.get(name);
      if (value) headers[name] = value;
    }
    return { id, status: res.status, headers, body: await res.text() } satisfies BridgeAnswer;
  };

  for await (const line of stdio.lines) {
    if (!line.trim()) continue;
    track(handle(line).then((answer) => stdio.write(`${JSON.stringify(answer)}\n`)));
  }
  while (running.size) await Promise.all(running);
}
