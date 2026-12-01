// SPDX-License-Identifier: Apache-2.0
// `codefree mcp` (ADR-027; doc/07-clients.md): the user's MCP servers behind the gateway's /mcp. REVIEW REQUIRED.
//   add      a synced config; adding it on this machine approves it here. `--from <id>` takes the command and
//            arguments from an MCP server manifest (registry/mcp) and asks for the env values it needs
//   approve  lets a config synced from another machine run here (shows the exact command first)
//   remove   deletes the config everywhere      list   configs and whether each may run here
//   token    a tool token with only the `mcp` scope, for an MCP client
import { clientSchema as c } from '@codefree/db/client';
import { generateToolToken, hashToken, MCP_SCOPE } from '@codefree/gateway-core/server';
import type { McpServer, McpServerData } from '@codefree/sync';
import { and, eq, isNull } from 'drizzle-orm';
import { flag, flagAll, has } from '../args.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { DEFAULT_GATEWAY_PORT } from '../gateway-runtime.js';
import { ask } from '../io.js';
import { knownMcpServers } from '../manifests.js';
import { checkServer, commandLine, fingerprint } from '../mcp/config.js';
import { changeSettings } from '../settings-sync.js';
import { type Ctx, emit } from './common.js';

const USAGE = `Usage:
  codefree mcp list
  codefree mcp add <name> [--env NAME=value] -- <command> [args...]   (write paths as {home}/… or {env:NAME})
  codefree mcp add <name> --from <id> [--env NAME=value] [-- args...]  (a server from the registry)
  codefree mcp approve <name> [--yes]
  codefree mcp remove <name>
  codefree mcp token [--tool <name>]`;

type State = 'approved' | 'waiting for approval' | 'changed since approval';

async function servers(ctx: Ctx) {
  const db = await ctx.services.db();
  const approvals = new Map((await db.select().from(c.mcpApproval)).map((a) => [a.serverId, a.fingerprint]));
  const rows = await db.select().from(c.mcpServer);
  return Promise.all(
    rows.map(async (row) => {
      const data = row.config as McpServerData;
      const approved = approvals.get(row.id);
      const state: State = !approved
        ? 'waiting for approval'
        : approved === (await fingerprint(data))
          ? 'approved'
          : 'changed since approval';
      return { id: row.id, data, state };
    }),
  );
}

async function byName(ctx: Ctx, name: string | undefined) {
  if (!name) throw usageError(USAGE);
  const found = (await servers(ctx)).find((s) => s.data.name === name);
  if (!found)
    throw new CliError(`No MCP server ${name}. See \`codefree mcp list\`.`, ExitCode.usage, 'not_found');
  return found;
}

async function approve(ctx: Ctx, serverId: string, data: McpServerData) {
  const db = await ctx.services.db();
  const row = { serverId, fingerprint: await fingerprint(data), approvedAt: ctx.services.clock.now() };
  await db.insert(c.mcpApproval).values(row).onConflictDoUpdate({ target: c.mcpApproval.serverId, set: row });
}

/**
 * The command and arguments from an MCP server manifest, with the user's arguments after them. Asks for each env value
 * the manifest needs and `--env` didn't give (or says which flag to pass where it can't ask); optional ones it leaves.
 */
async function fromManifest(
  ctx: Ctx,
  name: string,
  id: string,
  extra: string[],
  env: Record<string, string>,
): Promise<[string, string[]]> {
  const manifests = await knownMcpServers(ctx.services);
  const manifest = manifests.find((m) => m.id === id);
  if (!manifest)
    throw new CliError(
      `No MCP server ${id} in the registry. Known: ${manifests.map((m) => m.id).join(', ')}.`,
      ExitCode.usage,
      'not_found',
    );
  if (manifest.user_args?.required && extra.length === 0)
    throw usageError(
      `${manifest.name} needs more: ${manifest.user_args.description}\nAdd them after --: codefree mcp add ${name} --from ${id} -- …`,
    );
  for (const need of manifest.env ?? []) {
    if (!need.required || env[need.name] !== undefined) continue;
    const value = await ask(
      ctx.services.io,
      `${need.name} (${need.description}): `,
      `pass --env ${need.name}=…`,
      need.secret === true,
    );
    if (!value) throw usageError(`${manifest.name} needs ${need.name}.`);
    env[need.name] = value;
  }
  return [manifest.command, [...manifest.args, ...extra]];
}

export async function mcp(ctx: Ctx, action: string | undefined, words: string[]): Promise<void> {
  const { services } = ctx;
  const db = await services.db();
  switch (action) {
    case undefined:
    case 'list': {
      const list = await servers(ctx);
      emit(
        ctx,
        list.map((s) => ({ name: s.data.name, command: commandLine(s.data), state: s.state })),
        () =>
          list.length === 0
            ? 'No MCP servers. Add one with `codefree mcp add <name> -- <command> [args...]`.'
            : list.map((s) => `${s.data.name}  ${s.state}\n  ${commandLine(s.data)}`).join('\n'),
      );
      return;
    }
    case 'add': {
      const [name, ...rest] = words;
      if (!name) throw usageError(USAGE);
      const env: Record<string, string> = {};
      for (const pair of flagAll(ctx.args, 'env')) {
        const eq = pair.indexOf('=');
        if (eq <= 0) throw usageError(`--env takes NAME=value, not ${pair}.`);
        env[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
      const from = flag(ctx.args, 'from');
      const [command, args] = from
        ? await fromManifest(ctx, name, from, rest, env)
        : [rest[0], rest.slice(1)];
      if (!command) throw usageError(USAGE);
      const data: McpServerData = { name, command, args, ...(Object.keys(env).length ? { env } : {}) };
      const problem = checkServer(data);
      if (problem) throw usageError(problem);
      for (const [key, value] of Object.entries(env))
        if (!value) throw usageError(`--env ${key} needs a value.`);
      const existing = (await servers(ctx)).find((s) => s.data.name === name);
      // The document names the env values; the values, often keys, go to the key store (ADR-041).
      const server: McpServer = {
        name,
        command,
        args,
        ...(Object.keys(env).length ? { env: Object.keys(env) } : {}),
      };
      const dropped = Object.keys(existing?.data.env ?? {}).filter((key) => !(key in env));
      await changeSettings(ctx, [{ op: 'put_mcp_server', server }], {
        set: Object.entries(env).map(([key, value]) => ({ ref: `mcp:${name}:${key}`, value })),
        remove: dropped.map((key) => `mcp:${name}:${key}`),
      });
      await approve(ctx, `mcp:${name}`, data); // typed on this machine: it may run here
      emit(
        ctx,
        { name, command: commandLine(data), state: 'approved' },
        () =>
          `${existing ? 'Updated' : 'Added'} ${name}. Its tools are ${name}.* on /mcp. Other machines run it only after \`codefree mcp approve ${name}\` there.`,
      );
      return;
    }
    case 'approve': {
      const server = await byName(ctx, words[0]);
      const line = commandLine(server.data);
      if (!has(ctx.args, 'yes')) {
        services.io.err(
          `${server.data.name} starts this command on this machine when an MCP client uses it:\n  ${line}`,
        );
        const answer = await ask(services.io, 'Allow it? [y/N] ', 'pass --yes to approve without asking');
        if (!/^y(es)?$/i.test(answer)) throw new CliError('Not approved.', ExitCode.error, 'declined');
      }
      await approve(ctx, server.id, server.data);
      emit(
        ctx,
        { name: server.data.name, command: line, state: 'approved' },
        () => `Approved ${server.data.name}.`,
      );
      return;
    }
    case 'remove': {
      const server = await byName(ctx, words[0]);
      await changeSettings(ctx, [{ op: 'remove_mcp_server', name: server.data.name }], {
        remove: Object.keys(server.data.env ?? {}).map((key) => `mcp:${server.data.name}:${key}`),
      });
      await db.delete(c.mcpApproval).where(eq(c.mcpApproval.serverId, server.id));
      emit(ctx, { removed: server.data.name }, () => `Removed ${server.data.name}.`);
      return;
    }
    case 'token': {
      const tool = flag(ctx.args, 'tool') ?? 'mcp-client';
      const now = services.clock.now();
      // One MCP token per tool: a new one replaces the last.
      await db
        .update(c.localToken)
        .set({ revokedAt: now })
        .where(
          and(eq(c.localToken.tool, tool), isNull(c.localToken.profile), isNull(c.localToken.revokedAt)),
        );
      const token = generateToolToken();
      await db.insert(c.localToken).values({
        hash: await hashToken(token),
        tool,
        profile: null,
        scopes: [MCP_SCOPE],
        createdAt: now,
        expiresAt: null,
      });
      const port = Number(
        flag(ctx.args, 'port') ?? services.env.CODEFREE_GATEWAY_PORT ?? DEFAULT_GATEWAY_PORT,
      );
      const url = `http://127.0.0.1:${port}/mcp`;
      emit(
        ctx,
        { url, token, header: `Authorization: Bearer ${token}` },
        () => `MCP endpoint: ${url}\nHeader: Authorization: Bearer ${token}\nThe token works for /mcp only.`,
      );
      return;
    }
    default:
      throw usageError(USAGE);
  }
}
