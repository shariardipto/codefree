// SPDX-License-Identifier: Apache-2.0
// `codefree stats` and `codefree logs`: this device's analytics and request log (analytics.ts; ADR-051).
import { analytics, isRange, type LogFilter, type Range, requestLog, setKeepPrompts } from '../analytics.js';
import { flag, has } from '../args.js';
import { usageError } from '../errors.js';
import { reloadGateway } from '../gateway-reload.js';
import type { Ctx } from './common.js';
import { emit } from './common.js';

const RANGE_USAGE = '--range is 24h, 7d, 30d or 90d.';

function rangeOf(ctx: Ctx, fallback: Range): Range {
  const value = flag(ctx.args, 'range') ?? fallback;
  if (!isRange(value)) throw usageError(RANGE_USAGE);
  return value;
}

const ms = (value: number | null) => (value === null ? '-' : `${value} ms`);
const rate = (value: number | null) => (value === null ? '-' : `${Math.round(value * 100)}%`);

export async function stats(ctx: Ctx): Promise<void> {
  const range = rangeOf(ctx, '24h');
  const by = flag(ctx.args, 'by') ?? 'model';
  if (by !== 'provider' && by !== 'model' && by !== 'tool')
    throw usageError('--by is provider, model or tool.');
  const result = await analytics(ctx.services, range);
  const groups = by === 'provider' ? result.by_provider : by === 'tool' ? result.by_tool : result.by_model;
  emit(ctx, result, () => {
    const t = result.totals;
    return [
      `Last ${range} on this computer: ${t.requests} calls, ${rate(t.success_rate)} succeeded, ${t.input_tokens} tokens in and ${t.output_tokens} out.`,
      `Latency p50 ${ms(t.latency_p50)}, p95 ${ms(t.latency_p95)}. First token p50 ${ms(t.ttft_p50)}, p95 ${ms(t.ttft_p95)}.`,
      ...(groups.length > 0 ? ['', `By ${by}:`] : []),
      ...groups.map(
        (g) =>
          `  ${g.key}: ${g.requests} calls, ${rate(g.success_rate)}, ${g.input_tokens}/${g.output_tokens} tokens, p50 ${ms(g.latency_p50)}, p95 ${ms(g.latency_p95)}`,
      ),
    ].join('\n');
  });
}

export async function logs(ctx: Ctx, action: string | undefined, value: string | undefined): Promise<void> {
  if (action === 'prompts') {
    if (value !== 'on' && value !== 'off') throw usageError('Usage: codefree logs prompts on|off');
    await setKeepPrompts(ctx.services, value === 'on');
    await reloadGateway(ctx.services).catch(() => false);
    emit(ctx, { prompts: value === 'on' }, () =>
      value === 'on'
        ? 'The request log now keeps the last user message of each request, on this computer only.'
        : 'The request log no longer keeps prompts, and the ones it kept are gone.',
    );
    return;
  }
  if (action !== undefined)
    throw usageError(
      'Usage: codefree logs [--range 24h|7d|30d|90d] [--provider <id>] [--model <id>] [--tool <name>] [--ok|--errors] [--limit 100] | logs prompts on|off',
    );
  const filter: LogFilter = { range: rangeOf(ctx, '7d') };
  for (const key of ['provider', 'model', 'tool'] as const) {
    const v = flag(ctx.args, key);
    if (v) filter[key] = v;
  }
  if (has(ctx.args, 'ok')) filter.status = 'ok';
  if (has(ctx.args, 'errors')) filter.status = 'error';
  const limit = flag(ctx.args, 'limit');
  if (limit !== undefined) {
    if (!/^\d+$/.test(limit)) throw usageError('--limit is a number.');
    filter.limit = Number(limit);
  }
  const rows = await requestLog(ctx.services, filter);
  emit(ctx, rows, () =>
    rows.length === 0
      ? 'No requests match.'
      : rows
          .map(
            (r) =>
              `${r.at.slice(0, 19).replace('T', ' ')}  ${r.tool ?? '-'}  ${r.provider}/${r.model}  ${r.error_kind ? `${r.error_kind}${r.error ? `: ${r.error}` : ''}` : 'ok'}  ${ms(r.latency_ms)}  ${r.input_tokens ?? 0}/${r.output_tokens ?? 0} tokens${r.route?.includes('fallbacks=') ? `  (${r.route})` : ''}`,
          )
          .join('\n'),
  );
}
