// SPDX-License-Identifier: Apache-2.0
// setup, launch and gateway autostart (doc/04-gateway.md, external agents).
//   setup <tool>   mints a tool token, backs up the tool's config and writes the gateway into it (--dry-run: diff)
//   launch <tool>  writes nothing: runs the tool with a 12-hour token in its environment
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { clientSchema as c } from '@codefree/db/client';
import { generateToolToken, hashToken } from '@codefree/gateway-core/server';
import type { ToolInfo } from '@codefree/registry';
import { and, eq, isNull } from 'drizzle-orm';
import { flag, has } from '../args.js';
import { type Ctx, emit, syncIfSignedIn } from '../commands/common.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { DEFAULT_GATEWAY_PORT, gatewayAdminToken } from '../gateway-runtime.js';
import { writeItem } from '../items.js';
import { localDeviceId } from '../local.js';
import { approveLocalTool, knownTools } from '../manifests.js';
import { loadItemKeys } from '../vault.js';
import { applyJson, applyToml, applyYaml, fill, lineDiff } from './writers.js';

export const LAUNCH_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const DRY_RUN_TOKEN = 'cfk_DRY-RUN-TOKEN';

const portOf = (ctx: Ctx) =>
  Number(flag(ctx.args, 'port') ?? ctx.services.env.CODEFREE_GATEWAY_PORT ?? DEFAULT_GATEWAY_PORT);
const expandHome = (ctx: Ctx, path: string) =>
  path.startsWith('~') ? join(ctx.services.home, path.slice(1)) : path;

async function chosenProfile(ctx: Ctx): Promise<string> {
  const named = flag(ctx.args, 'profile');
  const db = await ctx.services.db();
  const profiles = await db.select({ name: c.profile.name }).from(c.profile);
  const name = named ?? profiles[0]?.name ?? 'coding';
  if (!profiles.some((p) => p.name === name)) {
    ctx.services.io.err(
      `Profile codefree/${name} doesn't exist yet. Create it with \`codefree profiles add ${name} --model <id>\`.`,
    );
  }
  return name;
}

/** A tool token: hashed in local_token. A setup token replaces the tool's previous one (one per tool and profile). */
async function mintToken(ctx: Ctx, tool: string, profile: string, expiresAt?: number): Promise<string> {
  const db = await ctx.services.db();
  const now = ctx.services.clock.now();
  if (expiresAt === undefined) {
    await db
      .update(c.localToken)
      .set({ revokedAt: now })
      .where(
        and(
          eq(c.localToken.tool, tool),
          eq(c.localToken.profile, profile),
          isNull(c.localToken.revokedAt),
          isNull(c.localToken.expiresAt),
        ),
      );
  }
  const token = generateToolToken();
  await db.insert(c.localToken).values({
    hash: await hashToken(token),
    tool,
    profile,
    scopes: ['gateway'],
    createdAt: now,
    expiresAt: expiresAt ?? null,
  });
  return token;
}

/** Claude-style model names the tool sends, aliased to the profile (synced, so it needs the vault). */
async function ensureAliases(ctx: Ctx, tool: ToolInfo, profile: string): Promise<void> {
  if (!tool.aliases?.length) return;
  const keys = await loadItemKeys(ctx.services);
  if (!keys) {
    ctx.services.io.err(
      'Unlock the vault (`codefree unlock`) and run setup again to add model aliases for this tool.',
    );
    return;
  }
  const db = await ctx.services.db();
  const existing = new Set(
    (await db.select({ name: c.modelAlias.name }).from(c.modelAlias)).map((a) => a.name),
  );
  const deviceId = await localDeviceId(db);
  let added = 0;
  for (const pattern of tool.aliases) {
    if (existing.has(pattern)) continue;
    await writeItem(
      db,
      keys,
      deviceId,
      'alias',
      { name: pattern, target_kind: 'profile', target: profile },
      { now: ctx.services.clock.now() },
    );
    added++;
  }
  if (added > 0) await syncIfSignedIn(ctx);
}

function render(
  tool: ToolInfo,
  existing: string | undefined,
  vars: Record<string, string>,
  path: string,
): string {
  const fillAll = (m: Record<string, string> = {}) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, fill(v, vars)]));
  const config = tool.config;
  if (config.kind === 'json') return applyJson(existing, fillAll(config.set), path);
  if (config.kind === 'yaml') {
    return applyYaml(
      existing,
      {
        set: fillAll(config.set),
        ...(config.list
          ? {
              list: {
                path: config.list.path,
                match: fillAll(config.list.match),
                item: fillAll(config.list.item),
              },
            }
          : {}),
      },
      path,
    );
  }
  const tables = Object.fromEntries(
    Object.entries(config.tables ?? {}).map(([name, entries]) => [
      name,
      Object.fromEntries(
        Object.entries(entries).map(([k, v]) => [k, typeof v === 'string' ? fill(v, vars) : fillAll(v)]),
      ),
    ]),
  );
  return applyToml(existing, fillAll(config.set), tables);
}

function baseUrl(ctx: Ctx, tool: Pick<ToolInfo, 'base_url'>): string {
  return `http://127.0.0.1:${portOf(ctx)}${tool.base_url === 'v1' ? '/v1' : ''}`;
}

async function setupGeneric(ctx: Ctx): Promise<void> {
  const profile = await chosenProfile(ctx);
  const dry = has(ctx.args, 'dry-run');
  const token = dry ? DRY_RUN_TOKEN : await mintToken(ctx, 'generic', profile);
  const url = baseUrl(ctx, { base_url: 'v1' });
  const model = `codefree/${profile}`;
  const curl = `curl ${url}/chat/completions -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}]}'`;
  emit(ctx, { tool: 'generic', base_url: url, token, model }, () =>
    [
      `Point any OpenAI-compatible tool at:`,
      `  Base URL: ${url}`,
      `  API key:  ${token}`,
      `  Model:    ${model}`,
      '',
      curl,
    ].join('\n'),
  );
}

export async function setup(ctx: Ctx, toolId: string | undefined): Promise<void> {
  const tools = await knownTools(await ctx.services.db());
  if (!toolId)
    throw usageError(
      `Usage: codefree setup <tool> [--profile <name>] [--dry-run]. Tools: ${tools.map((t) => t.id).join(', ')}, generic`,
    );
  if (toolId === 'generic') return setupGeneric(ctx);
  const tool = tools.find((t) => t.id === toolId);
  if (!tool)
    throw usageError(`Unknown tool '${toolId}'. Tools: ${tools.map((t) => t.id).join(', ')}, generic`);
  const dry = has(ctx.args, 'dry-run');
  // A tool added on this device writes its config only once this device approves it (manifests.ts).
  if (!dry) await approveLocalTool(ctx.services, ctx.args, tool);
  const profile = await chosenProfile(ctx);
  const token = dry ? DRY_RUN_TOKEN : await mintToken(ctx, tool.id, profile);
  const vars = { base_url: baseUrl(ctx, tool), token, model: `codefree/${profile}`, profile };

  if (tool.config.kind === 'manual') {
    const fields = Object.fromEntries(
      Object.entries(tool.config.fields ?? {}).map(([k, v]) => [k, fill(v, vars)]),
    );
    emit(ctx, { tool: tool.id, fields }, () =>
      [
        `Open ${tool.name}'s settings and enter:`,
        ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`),
      ].join('\n'),
    );
    return;
  }

  const path = expandHome(ctx, tool.config.path as string);
  const existing = await readFile(path, 'utf8').catch(() => undefined);
  const next = render(tool, existing, vars, path);
  if (dry) {
    emit(
      ctx,
      { tool: tool.id, path, diff: lineDiff(existing ?? '', next) },
      () => `${path}\n${lineDiff(existing ?? '', next)}`,
    );
    return;
  }
  let backup: string | null = null;
  if (existing !== undefined && existing !== next) {
    const stamp = new Date(ctx.services.clock.now()).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
    backup = `${path}.codefree-backup-${stamp}`;
    await copyFile(path, backup);
  }
  await mkdir(dirname(path), { recursive: true });
  // A new file holds a token, so only the user may read it; an existing file keeps its permissions.
  await writeFile(path, next, existing === undefined ? { mode: 0o600 } : {});
  await ensureAliases(ctx, tool, profile);
  const offer = ctx.services.io.interactive && !has(ctx.args, 'autostart') && ctx.services.exec !== undefined;
  const wantsAutostart =
    has(ctx.args, 'autostart') ||
    (offer &&
      /^y/i.test(await ctx.services.io.prompt('Start the gateway automatically when you log in? [y/N] ')));
  if (wantsAutostart) await autostart(ctx);
  emit(ctx, { tool: tool.id, path, backup, model: vars.model }, () =>
    [
      `Configured ${tool.name} to use codefree/${profile} through the gateway.`,
      `  ${path}`,
      ...(backup ? [`  Backup: ${backup}`] : []),
      'Start the gateway with `codefree gateway start`, or `codefree gateway autostart`.',
    ].join('\n'),
  );
}

export async function launch(ctx: Ctx, toolId: string | undefined, toolArgs: string[]): Promise<number> {
  const tools = await knownTools(await ctx.services.db());
  const tool = tools.find((t) => t.id === toolId);
  if (!tool)
    throw usageError(
      `Usage: codefree launch <tool>. Tools: ${tools
        .filter((t) => t.launch)
        .map((t) => t.id)
        .join(', ')}`,
    );
  if (!tool.launch)
    throw usageError(`${tool.name} runs inside an editor; use \`codefree setup ${tool.id}\` instead.`);
  // A tool added on this device runs only once this device approves its command (manifests.ts).
  await approveLocalTool(ctx.services, ctx.args, tool);
  const spawn = ctx.services.spawn;
  if (!spawn) throw new CliError('This build cannot launch tools.', ExitCode.error, 'unsupported');
  const port = portOf(ctx);
  const admin = await gatewayAdminToken(ctx.services);
  const running = await ctx.services
    .fetch(`http://127.0.0.1:${port}/local/status`, {
      headers: { authorization: `Bearer ${admin}`, host: `127.0.0.1:${port}` },
    })
    .then((r) => r.ok)
    .catch(() => false);
  if (!running)
    throw new CliError(
      'The gateway is not running. Start it with `codefree gateway start --background`.',
      ExitCode.error,
      'not_running',
    );
  const profile = await chosenProfile(ctx);
  const token = await mintToken(ctx, tool.id, profile, ctx.services.clock.now() + LAUNCH_TOKEN_TTL_MS);
  const vars = { base_url: baseUrl(ctx, tool), token, model: `codefree/${profile}`, profile };
  const env = Object.fromEntries(Object.entries(tool.launch.env ?? {}).map(([k, v]) => [k, fill(v, vars)]));
  const args = [...(tool.launch.args ?? []).map((a) => fill(a, vars)), ...toolArgs];
  return spawn(tool.launch.command, args, env);
}

// ---------------------------------------------------------------------------------------------------------------
// Autostart: the gateway starts when the user logs in.

const quoteArg = (arg: string) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);
const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The login item for `platform`. macOS and Linux paths are POSIX whatever machine builds the plan. */
export function autostartPlan(platform: string, home: string, command: string[], port: number) {
  const run = [...command, 'gateway', 'start', '--port', String(port)];
  if (platform === 'darwin') {
    const path = posix.join(home, 'Library', 'LaunchAgents', 'dev.codefree.gateway.plist');
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.codefree.gateway</string>
  <key>ProgramArguments</key>
  <array>
${run.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>${xml(posix.join(home, 'Library', 'Logs', 'codefree-gateway.log'))}</string>
</dict>
</plist>
`;
    return {
      file: { path, content },
      enable: [['launchctl', ['load', '-w', path]]] as Array<[string, string[]]>,
      disable: [['launchctl', ['unload', '-w', path]]] as Array<[string, string[]]>,
    };
  }
  if (platform === 'linux') {
    const path = posix.join(home, '.config', 'systemd', 'user', 'codefree-gateway.service');
    const content = `[Unit]
Description=Codefree local gateway

[Service]
ExecStart=${run.map(quoteArg).join(' ')}
Restart=on-failure

[Install]
WantedBy=default.target
`;
    return {
      file: { path, content },
      enable: [
        ['systemctl', ['--user', 'daemon-reload']],
        ['systemctl', ['--user', 'enable', '--now', 'codefree-gateway.service']],
      ] as Array<[string, string[]]>,
      disable: [['systemctl', ['--user', 'disable', '--now', 'codefree-gateway.service']]] as Array<
        [string, string[]]
      >,
    };
  }
  if (platform === 'win32') {
    return {
      file: undefined,
      enable: [
        [
          'schtasks',
          [
            '/Create',
            '/TN',
            'Codefree Gateway',
            '/TR',
            run.map(quoteArg).join(' '),
            '/SC',
            'ONLOGON',
            '/RL',
            'LIMITED',
            '/F',
          ],
        ],
      ] as Array<[string, string[]]>,
      disable: [['schtasks', ['/Delete', '/TN', 'Codefree Gateway', '/F']]] as Array<[string, string[]]>,
    };
  }
  throw new CliError(`Autostart isn't supported on ${platform}.`, ExitCode.error, 'unsupported');
}

export async function autostart(ctx: Ctx): Promise<void> {
  const { services } = ctx;
  const off = has(ctx.args, 'off');
  const plan = autostartPlan(services.platform, services.home, services.selfCommand, portOf(ctx));
  const commands = off ? plan.disable : plan.enable;
  if (has(ctx.args, 'dry-run')) {
    emit(ctx, { file: off ? null : (plan.file ?? null), commands }, () =>
      [
        ...(plan.file && !off ? [`Would write ${plan.file.path}:`, plan.file.content] : []),
        ...commands.map(([c2, a]) => `Would run: ${c2} ${a.join(' ')}`),
      ].join('\n'),
    );
    return;
  }
  const exec = services.exec;
  if (!exec) throw new CliError('This build cannot set up autostart.', ExitCode.error, 'unsupported');
  if (plan.file && !off) {
    await mkdir(dirname(plan.file.path), { recursive: true });
    await writeFile(plan.file.path, plan.file.content);
  }
  for (const [command, args] of commands) {
    try {
      await exec(command, args);
    } catch (error) {
      if (!off)
        throw new CliError(
          `${command} failed: ${error instanceof Error ? error.message : String(error)}`,
          ExitCode.error,
          'autostart_failed',
        );
    }
  }
  if (plan.file && off) await rm(plan.file.path, { force: true });
  emit(ctx, { autostart: !off }, () =>
    off ? 'The gateway no longer starts at login.' : 'The gateway now starts when you log in.',
  );
}
