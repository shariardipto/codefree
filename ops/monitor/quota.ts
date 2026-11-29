// SPDX-License-Identifier: Apache-2.0
// quota-watch (doc/16-operations.md, monitoring): today's use of the Workers Free limits (doc/09-hosting.md) from
// Cloudflare's GraphQL Analytics API, flagged at 70%. Runs with plain Node (type stripping), so it imports nothing.
//   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node ops/monitor/quota.ts
// Prints a Markdown report. Writes `alert=true|false` to $GITHUB_OUTPUT when it's set.
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ALERT_AT = 0.7;

/** doc/09-hosting.md, free limits (per day unless noted). */
export const FREE_LIMITS = {
  workerRequests: 100_000,
  d1RowsRead: 5_000_000,
  d1RowsWritten: 100_000,
  d1StorageBytes: 500 * 1024 * 1024, // per database
  durableObjectRequests: 100_000,
} as const;

export type Metric = keyof typeof FREE_LIMITS;
export type Usage = Partial<Record<Metric, number>>;

const LABELS: Record<Metric, string> = {
  workerRequests: 'Worker requests',
  d1RowsRead: 'D1 rows read',
  d1RowsWritten: 'D1 rows written',
  d1StorageBytes: 'D1 storage',
  durableObjectRequests: 'Durable Object requests',
};

export const QUERY = `query Usage($account: String!, $day: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workers: workersInvocationsAdaptive(limit: 10000, filter: { date: $day }) { sum { requests } }
      d1: d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date: $day }) { sum { rowsRead rowsWritten } }
      storage: d1StorageAdaptiveGroups(limit: 10000, filter: { date: $day }) { max { databaseSizeBytes } }
      durableObjects: durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { date: $day }) { sum { requests } }
    }
  }
}`;

type Groups = Array<Record<string, Record<string, number | undefined> | undefined>> | undefined;

const total = (groups: Groups, part: string, field: string) =>
  groups === undefined ? undefined : groups.reduce((n, g) => n + (g[part]?.[field] ?? 0), 0);
const most = (groups: Groups, part: string, field: string) =>
  groups === undefined ? undefined : groups.reduce((n, g) => Math.max(n, g[part]?.[field] ?? 0), 0);

/** The usage in a GraphQL answer. A part the API didn't return stays unknown rather than zero. */
export function usageFrom(answer: unknown): Usage {
  const account = (answer as { data?: { viewer?: { accounts?: Array<Record<string, Groups>> } } })?.data
    ?.viewer?.accounts?.[0];
  if (!account) return {};
  const usage: Usage = {
    workerRequests: total(account.workers, 'sum', 'requests'),
    d1RowsRead: total(account.d1, 'sum', 'rowsRead'),
    d1RowsWritten: total(account.d1, 'sum', 'rowsWritten'),
    d1StorageBytes: most(account.storage, 'max', 'databaseSizeBytes'),
    durableObjectRequests: total(account.durableObjects, 'sum', 'requests'),
  };
  return Object.fromEntries(Object.entries(usage).filter(([, v]) => v !== undefined)) as Usage;
}

export interface Report {
  alert: boolean;
  lines: string[];
}

export function evaluate(usage: Usage, errors: string[] = []): Report {
  const lines = ['| Resource | Used today | Free limit | Share |', '| --- | --- | --- | --- |'];
  let alert = false;
  for (const metric of Object.keys(FREE_LIMITS) as Metric[]) {
    const used = usage[metric];
    const limit = FREE_LIMITS[metric];
    if (used === undefined) {
      lines.push(`| ${LABELS[metric]} | unknown | ${limit.toLocaleString('en-US')} | – |`);
      continue;
    }
    const share = used / limit;
    if (share >= ALERT_AT) alert = true;
    const mark = share >= ALERT_AT ? ' ⚠️' : '';
    lines.push(
      `| ${LABELS[metric]} | ${used.toLocaleString('en-US')} | ${limit.toLocaleString('en-US')} | ${Math.round(share * 100)}%${mark} |`,
    );
  }
  for (const error of errors) lines.push('', `Couldn't read part of the analytics: ${error}`);
  return { alert, lines };
}

async function main(): Promise<void> {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) {
    console.log('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not set; nothing to check.');
    return;
  }
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      query: QUERY,
      variables: { account, day: new Date().toISOString().slice(0, 10) },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const answer = (await res.json()) as { errors?: Array<{ message?: string }> };
  const report = evaluate(
    usageFrom(answer),
    (answer.errors ?? []).map((e) => e.message ?? 'unknown error'),
  );
  console.log(report.lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `alert=${report.alert}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
