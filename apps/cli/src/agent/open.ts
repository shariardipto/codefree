// SPDX-License-Identifier: Apache-2.0
// The agent engine as the CLI runs it (doc/07-clients.md): model calls go to the local gateway in this process,
// with a token that exists only for this run, so no gateway server is needed. Sessions are kept in the client
// database; files and commands go through the disk workspace.
import { Engine, gatewayModel } from '@codefree/agent';
import { clientSchema as c } from '@codefree/db/client';
import { generateToolToken, hashToken } from '@codefree/gateway-core/server';
import { flag } from '../args.js';
import type { Ctx } from '../commands/common.js';
import { usageError } from '../errors.js';
import { createLocalGateway } from '../gateway-runtime.js';
import { SqliteSessionStore } from './store.js';
import { openWorkspace } from './workspace.js';

export interface Agent {
  engine: Engine;
  /** The model sessions use unless they name one. */
  model: string;
  /** Saves route health. Call once the agent is done. */
  close(): Promise<void>;
}

/** `--model`, else the `coding` profile, else the first profile. */
async function defaultModel(ctx: Ctx, required: boolean): Promise<string> {
  const named = flag(ctx.args, 'model');
  if (named) return named;
  const profiles = await (await ctx.services.db()).select().from(c.profile);
  const profile = profiles.find((p) => p.name === 'coding') ?? profiles[0];
  if (profile) return `codefree/${profile.name}`;
  if (!required) return 'codefree/coding';
  throw usageError('No profiles yet: pass --model, or create one with `codefree profiles add`.');
}

/** `modelRequired: false` (serve): sessions may name their own model, so no profile is needed to start. */
export async function openAgent(ctx: Ctx, options: { modelRequired?: boolean } = {}): Promise<Agent> {
  const model = await defaultModel(ctx, options.modelRequired ?? true);
  const token = generateToolToken();
  const hash = await hashToken(token);
  const gateway = await createLocalGateway(ctx.services, {
    tokens: {
      lookup: async (h) =>
        h === hash ? { tool: 'codefree-agent', profile: null, scopes: ['gateway'] } : undefined,
    },
  });
  const host = `127.0.0.1:${gateway.port}`;
  const engine = new Engine({
    model: gatewayModel({
      baseUrl: `http://${host}`,
      token,
      // The gateway's own handler, in this process: the request is what a tool would send it over HTTP.
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set('host', host);
        return gateway.handler(new Request(input, { ...init, headers }));
      }) as typeof fetch,
    }),
    workspace: openWorkspace,
    store: new SqliteSessionStore(await ctx.services.db()),
    defaultModel: model,
  });
  return { engine, model, close: () => gateway.saveHealth() };
}
