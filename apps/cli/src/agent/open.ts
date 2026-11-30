// SPDX-License-Identifier: Apache-2.0
// The agent engine as the CLI runs it (doc/07-clients.md): model calls go to the local gateway in this process,
// with a token that exists only for this run, so no gateway server is needed. Sessions are kept in the client
// database; files and commands go through the disk workspace.
import { AgentError, Engine, gatewayModel } from '@codefree/agent';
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
  /** Fills in the middle through the same gateway (`serve --stdio`'s `complete`, for editors' inline completions). */
  complete(params: Record<string, unknown>): Promise<{ text: string; model: string; route: string }>;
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
  const complete: Agent['complete'] = async (params) => {
    const model = typeof params.model === 'string' ? params.model.trim() : '';
    if (!model)
      throw new AgentError(
        'invalid',
        'Pick a model that fills in the middle (codefree.inlineCompletions.model).',
      );
    if (typeof params.prompt !== 'string') throw new AgentError('invalid', 'prompt must be a string.');
    const res = await gateway.handler(
      new Request(`http://${host}/v1/completions`, {
        method: 'POST',
        headers: { host, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: params.prompt,
          ...(typeof params.suffix === 'string' ? { suffix: params.suffix } : {}),
          max_tokens: typeof params.maxTokens === 'number' ? params.maxTokens : 128,
          ...(Array.isArray(params.stop) ? { stop: params.stop } : {}),
          temperature: 0.2,
        }),
      }),
    );
    const body = (await res.json()) as { choices?: Array<{ text?: string }>; error?: { message?: string } };
    if (!res.ok) throw new Error(body.error?.message ?? `The gateway answered ${res.status}.`);
    return {
      text: body.choices?.[0]?.text ?? '',
      model,
      route: res.headers.get('x-codefree-route') ?? '',
    };
  };
  return { engine, model, complete, close: () => gateway.saveHealth() };
}
