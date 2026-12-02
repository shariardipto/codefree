// SPDX-License-Identifier: Apache-2.0
// chat, gateway and doctor.
import { catalogProvider } from '@codefree/catalog';
import { clientSchema as c } from '@codefree/db/client';
import { generateToolToken, hashToken } from '@codefree/gateway-core/server';
import { ApiClient, resolveServer } from '../api.js';
import { flag, has } from '../args.js';
import { loadCliCatalog } from '../catalog.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { createLocalGateway, DEFAULT_GATEWAY_PORT, gatewayAdminToken } from '../gateway-runtime.js';
import { KIND_NAMES, localManifests, manifestProblem } from '../manifests.js';
import { cachedSettings } from '../settings-sync.js';
import { type Ctx, emit, sessionToken } from './common.js';

const portOf = (ctx: Ctx) => {
  const port = Number(
    flag(ctx.args, 'port') ?? ctx.services.env.CODEFREE_GATEWAY_PORT ?? DEFAULT_GATEWAY_PORT,
  );
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw usageError('--port must be a TCP port.');
  return port;
};

/** One-shot chat through the gateway, in this process (no server needed). */
export async function chat(ctx: Ctx, words: string[]): Promise<void> {
  const prompt =
    words.join(' ').trim() || (has(ctx.args, 'json') ? '' : (await ctx.services.io.readStdin()).trim());
  if (!prompt) throw usageError('Usage: codefree chat "your message" [--model <profile|alias|model>]');
  const db = await ctx.services.db();
  const model =
    flag(ctx.args, 'model') ?? `codefree/${(await db.select().from(c.profile)).at(0)?.name ?? ''}`;
  if (model === 'codefree/')
    throw usageError('No profiles yet: pass --model, or create one with `codefree profiles add`.');
  const token = generateToolToken();
  const hash = await hashToken(token);
  const gateway = await createLocalGateway(ctx.services, {
    tokens: {
      lookup: async (h) =>
        h === hash ? { tool: 'codefree-chat', profile: null, scopes: ['gateway'] } : undefined,
    },
  });
  const started = Date.now();
  const res = await gateway.handler(
    new Request(`http://127.0.0.1:${gateway.port}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        host: `127.0.0.1:${gateway.port}`,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(chatBody(ctx, model, prompt)),
    }),
  );
  await gateway.saveHealth();
  const body = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    error?: { message?: string };
  };
  const latency_ms = Date.now() - started;
  if (!res.ok)
    throw new CliError(
      body.error?.message ?? `HTTP ${res.status}`,
      res.status === 429 ? ExitCode.quotaOrPaused : ExitCode.error,
      'chat_failed',
    );
  const text = body.choices?.[0]?.message?.content ?? '';
  const route = res.headers.get('x-codefree-route') ?? '';
  const tokens = body.usage
    ? { input: body.usage.prompt_tokens ?? 0, output: body.usage.completion_tokens ?? 0 }
    : undefined;
  emit(ctx, { model, route, text, latency_ms, ...(tokens ? { tokens } : {}) }, () => text);
}

/** The request for `chat`: the prompt, and the playground's settings that were given (ADR-050). */
function chatBody(ctx: Ctx, model: string, prompt: string): Record<string, unknown> {
  const number = (name: string) => {
    const value = flag(ctx.args, name);
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n)) throw usageError(`--${name} takes a number.`);
    return n;
  };
  const system = flag(ctx.args, 'system');
  const temperature = number('temperature');
  const maxTokens = number('max-tokens');
  return {
    model,
    messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
  };
}

export async function gateway(ctx: Ctx, action: string | undefined): Promise<void> {
  const port = portOf(ctx);
  const host = ctx.services.gatewayHost;
  if (action === 'start') {
    if (!host) throw new CliError('This build cannot run the gateway.', ExitCode.error, 'unsupported');
    const started = await host.start({ port, background: has(ctx.args, 'background') });
    emit(
      ctx,
      { started: true, port: started.port, pid: started.pid ?? null },
      () => `Gateway listening on http://127.0.0.1:${started.port}`,
    );
    return;
  }
  if (action === 'stop') {
    if (!host) throw new CliError('This build cannot run the gateway.', ExitCode.error, 'unsupported');
    const stopped = await host.stop();
    emit(ctx, { stopped }, () => (stopped ? 'Gateway stopped.' : 'The gateway was not running.'));
    return;
  }
  if (action === undefined || action === 'status') {
    const admin = await gatewayAdminToken(ctx.services);
    try {
      const res = await ctx.services.fetch(`http://127.0.0.1:${port}/local/status`, {
        headers: { authorization: `Bearer ${admin}`, host: `127.0.0.1:${port}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const status = (await res.json()) as Record<string, unknown>;
      emit(
        ctx,
        { running: true, port, ...status },
        () => `Gateway running on port ${port} (${String(status.connections)} connections).`,
      );
    } catch {
      throw new CliError(
        `The gateway is not running on port ${port}. Start it with \`codefree gateway start\`.`,
        ExitCode.error,
        'not_running',
      );
    }
    return;
  }
  throw usageError('Usage: codefree gateway start|stop|status');
}

interface Check {
  check: string;
  ok: boolean;
  detail: string;
}

/** Health checks for support: server, session, key storage, local data, gateway and clock. */
export async function doctor(ctx: Ctx): Promise<void> {
  const { services } = ctx;
  const checks: Check[] = [];
  const server = await resolveServer(services, ctx.args);
  let serverDate: number | undefined;
  try {
    const res = await services.fetch(`${server}/api/v1/health`);
    serverDate = Date.parse(res.headers.get('date') ?? '');
    checks.push({ check: 'server', ok: res.ok, detail: `${server} answered ${res.status}` });
  } catch (error) {
    checks.push({
      check: 'server',
      ok: false,
      detail: `${server} unreachable: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
  const token = await sessionToken(services);
  if (!token) checks.push({ check: 'session', ok: true, detail: 'not signed in (local mode)' });
  else {
    try {
      await new ApiClient(server, services, token).call('/api/v1/bootstrap');
      checks.push({ check: 'session', ok: true, detail: 'signed in' });
    } catch (error) {
      checks.push({
        check: 'session',
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const catalog = await loadCliCatalog(services, ctx.args);
  checks.push({
    check: 'catalog',
    ok: catalog.catalog !== null && catalog.problem !== 'bad_signature',
    detail: catalog.catalog
      ? `${catalog.catalog.providers.length} providers, generated ${catalog.catalog.generated_at}${catalog.problem ? ` (${catalog.problem})` : ''}`
      : `none (${catalog.problem ?? 'not fetched'}): new models get assumed facts`,
  });
  // Connections whose provider failed the catalog's nightly probe are skipped by the gateway until it passes.
  const connections = await (await services.db()).select().from(c.connection);
  const disabled = connections.flatMap((conn) => {
    const probe = catalogProvider(catalog.catalog, conn.providerId ?? '')?.probe;
    return probe?.ok === false
      ? [`${conn.label} since ${probe.since ?? probe.checked}${probe.detail ? ` (${probe.detail})` : ''}`]
      : [];
  });
  checks.push({
    check: 'providers',
    ok: disabled.length === 0,
    detail: disabled.length
      ? `disabled by the nightly probe: ${disabled.join('; ')}`
      : `${connections.length} connection${connections.length === 1 ? '' : 's'}, none disabled`,
  });
  // The settings document (ADR-042): the account's copy and when it was read, or this machine's in local mode.
  const settings = await cachedSettings(await services.db());
  checks.push({
    check: 'settings',
    ok: true,
    detail: token
      ? settings.pulledAt
        ? `version ${settings.version}, read ${new Date(settings.pulledAt).toISOString()}`
        : 'not read yet: run `codefree sync`'
      : 'local mode (no account)',
  });
  checks.push({
    check: 'secrets',
    ok: services.secrets.kind !== 'memory',
    detail:
      services.secrets.kind === 'keychain'
        ? 'OS keychain'
        : services.secrets.kind === 'file'
          ? 'user-only file (no keychain found)'
          : 'memory only',
  });
  const db = await services.db();
  // Manifests added on this device (ADR-038): one that no longer passes its schema is left out until it's fixed.
  const added = await localManifests(db);
  const catalogIds = catalog.catalog?.providers.map((p) => p.id) ?? [];
  const broken = added.flatMap((m) => {
    const problem = manifestProblem(m.data, catalogIds);
    return problem ? [`${m.id} (${KIND_NAMES[m.kind]}): ${problem}`] : [];
  });
  checks.push({
    check: 'manifests',
    ok: broken.length === 0,
    detail: broken.length
      ? `added on this device but no longer valid, so not used: ${broken.join('; ')}`
      : `${added.length} added on this device`,
  });
  if (serverDate && Number.isFinite(serverDate)) {
    const skew = Math.abs(services.clock.now() - serverDate);
    checks.push({
      check: 'clock',
      ok: skew < 5 * 60_000,
      detail: `${Math.round(skew / 1000)} s from the server`,
    });
  }
  const failed = checks.filter((c2) => !c2.ok);
  emit(ctx, { ok: failed.length === 0, checks }, () =>
    checks.map((c2) => `${c2.ok ? 'ok  ' : 'FAIL'}  ${c2.check}: ${c2.detail}`).join('\n'),
  );
  if (failed.length > 0)
    throw new CliError(`${failed.length} checks failed.`, ExitCode.error, 'doctor_failed', true);
}
