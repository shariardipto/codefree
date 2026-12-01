// SPDX-License-Identifier: Apache-2.0
// What commands share: output in text or --json, and the signed-in session. Changes to the settings go through
// settings-sync.ts.
import { ApiClient, resolveServer } from '../api.js';
import { has, type ParsedArgs } from '../args.js';
import { signInRequired } from '../errors.js';
import type { Services } from '../services.js';

export interface Ctx {
  services: Services;
  args: ParsedArgs;
}

/** Prints `data` as JSON with --json, otherwise the human text. */
export function emit(ctx: Ctx, data: unknown, human: () => string): void {
  ctx.services.io.out(has(ctx.args, 'json') ? JSON.stringify(data) : human());
}

export async function sessionToken(services: Services): Promise<string | undefined> {
  return services.secrets.get('session');
}

export async function authedApi(ctx: Ctx): Promise<ApiClient> {
  const token = await sessionToken(ctx.services);
  if (!token) throw signInRequired();
  return new ApiClient(await resolveServer(ctx.services, ctx.args), ctx.services, token);
}
