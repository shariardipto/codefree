// SPDX-License-Identifier: Apache-2.0
// What the gateway's /mcp serves on this machine (ADR-027). REVIEW REQUIRED.
//   - `codefree.*`: Codefree's own tools, read only: profiles, models and usage. No keys, no prompts.
//   - `<server>.*`: each synced MCP server whose config this device approved, with the same fingerprint. Anything
//     else is never started. A server whose config changed is stopped, and waits for approval again.
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import type { McpCallResult, McpHub, McpSource, McpTool } from '@codefree/gateway-core';
import type { McpServerData } from '@codefree/sync';
import { asc, gte } from 'drizzle-orm';
import type { Services } from '../services.js';
import { checkServer, fingerprint } from './config.js';
import { StdioServer } from './stdio.js';

const DAY = 24 * 60 * 60 * 1000;
const json = (data: unknown): McpCallResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  structuredContent: data,
});
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

/** Codefree's own tools: what this machine has set up, read only. */
export function codefreeTools(db: ClientDb, now: () => number): McpSource {
  const tools: McpTool[] = [
    {
      name: 'profiles',
      title: 'Codefree profiles',
      description: 'The model profiles set up in Codefree: name, mode and models, in order.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'models',
      title: 'Codefree models',
      description: 'The models this machine can use through the Codefree gateway, by connection.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'usage',
      title: 'Codefree usage',
      description: 'Requests, failures and tokens by provider and model over the last days (default 7).',
      inputSchema: {
        type: 'object',
        properties: { days: { type: 'integer', minimum: 1, maximum: 90 } },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
  ];
  return {
    name: 'codefree',
    tools: async () => tools,
    async call(tool, args) {
      if (tool === 'profiles') {
        const profiles = await db.select().from(c.profile);
        const models = await db.select().from(c.profileModel).orderBy(asc(c.profileModel.position));
        return json({
          profiles: profiles.map((p) => ({
            name: `codefree/${p.name}`,
            mode: p.mode,
            models: models.filter((m) => m.profileId === p.id).map((m) => m.model),
          })),
        });
      }
      if (tool === 'models') {
        const connections = await db.select().from(c.connection);
        return json({
          connections: connections.map((r) => ({
            provider: r.providerId ?? 'custom',
            label: r.label,
            models: r.enabledModels,
          })),
        });
      }
      if (tool === 'usage') {
        const days = Number.isInteger(args.days) ? Math.min(90, Math.max(1, args.days as number)) : 7;
        const rows = await db
          .select()
          .from(c.usageLog)
          .where(gte(c.usageLog.at, now() - days * DAY));
        const byModel = new Map<
          string,
          { requests: number; failures: number; inputTokens: number; outputTokens: number }
        >();
        for (const row of rows) {
          const key = `${row.provider}/${row.model}`;
          const entry = byModel.get(key) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 };
          entry.requests += 1;
          if (row.errorKind) entry.failures += 1;
          entry.inputTokens += row.inputTokens ?? 0;
          entry.outputTokens += row.outputTokens ?? 0;
          byModel.set(key, entry);
        }
        return json({ days, models: [...byModel].map(([model, totals]) => ({ model, ...totals })) });
      }
      throw new Error(`No tool codefree.${tool}.`);
    },
  };
}

export class CliMcpHub implements McpHub {
  /** Servers created for approved configs, by item id. */
  private readonly running = new Map<string, { fingerprint: string; server: StdioServer }>();

  constructor(private readonly services: Services) {}

  async sources(): Promise<McpSource[]> {
    const db = await this.services.db();
    const approvals = new Map(
      (await db.select().from(c.mcpApproval)).map((a) => [a.serverId, a.fingerprint]),
    );
    const sources: McpSource[] = [codefreeTools(db, () => this.services.clock.now())];
    const names = new Set(['codefree']);
    const keep = new Set<string>();
    for (const row of await db.select().from(c.mcpServer).orderBy(asc(c.mcpServer.id))) {
      const data = row.config as McpServerData;
      const print = await fingerprint(data);
      if (approvals.get(row.id) !== print || checkServer(data) || names.has(data.name)) continue;
      names.add(data.name);
      keep.add(row.id);
      let entry = this.running.get(row.id);
      if (entry && entry.fingerprint !== print) {
        entry.server.stop();
        entry = undefined;
      }
      if (!entry) {
        entry = {
          fingerprint: print,
          server: new StdioServer(
            data,
            { home: this.services.home, env: this.services.env, platform: process.platform },
            { name: 'codefree', version: this.services.version },
          ),
        };
        this.running.set(row.id, entry);
      }
      sources.push(entry.server);
    }
    // Configs that were removed, changed or are no longer approved: stop their servers.
    for (const [id, entry] of this.running)
      if (!keep.has(id)) {
        entry.server.stop();
        this.running.delete(id);
      }
    return sources;
  }

  close(): void {
    for (const entry of this.running.values()) entry.server.stop();
    this.running.clear();
  }
}
