// SPDX-License-Identifier: Apache-2.0
// The `codefree` command (doc/07-clients.md, CLI): parse, dispatch, map errors to exit codes.
import { has, parseArgs } from './args.js';
import { login, logout, whoami } from './commands/account.js';
import { acp, code, run, serve } from './commands/agent.js';
import { logs, stats } from './commands/analytics.js';
import { bridge } from './commands/bridge.js';
import { type Ctx, emit, sessionToken } from './commands/common.js';
import { catalogCommand, models, profiles, providers, sync, tokens, usage } from './commands/data.js';
import { keys } from './commands/keys.js';
import { mcp } from './commands/mcp.js';
import { registry } from './commands/registry.js';
import { chat, doctor, gateway } from './commands/run.js';
import { CliError, ExitCode, signInRequired } from './errors.js';
import type { Services } from './services.js';
import { pullSettings } from './settings-sync.js';
import { autostart, launch, setup } from './setup/commands.js';
import { localApiKey } from './stats.js';
import { uploadUsageIfDue } from './usage-upload.js';

export const HELP = `codefree: your AI keys, connected once, usable everywhere.

  login [--name <device>]        sign in (opens the browser)       logout
                                 after local mode, this machine's setup joins the account ([--prefer local|server])
  whoami                         who is signed in
  providers add <id> [--key-stdin] [--base-url <url>] [--model <id>] [--embedding <id>] [--local]
  providers list | test <id> | enable <id> | disable <id> | remove <id>
  models [list] | use <model> [--connection <id>] [--profile <name>]
  profiles list | add <name> --model <id> [--mode auto] | remove <name>
  chat "<message>" [--model <name>]
  gateway start [--background] | stop | status | autostart [--off]   [--port 4141]
  setup <tool> [--profile <name>] [--dry-run] [--undo] [--autostart] | setup --status   launch <tool> [-- tool args]
                                 tools: claude-code, codex, continue, aider, cursor, zed, goose and more (setup --status), generic
  keys add|list|test|import|export|cap   tokens list | revoke <id>      apikey [--rotate]   sync     doctor     usage [--days 7]     catalog [--refresh]
  stats [--range 24h|7d|30d|90d] [--by provider|model|tool]        this computer's calls, success, tokens, latency p50/p95
  logs [--range 7d] [--provider <id>] [--model <id>] [--tool <name>] [--ok|--errors] [--limit 100] | logs prompts on|off
  code [task]                    the coding agent, in this folder: asks before edits, Undo all at the end
  run "<task>" [--allow-edits] [--allow-commands safe|all]   one task, no questions (--json: events as lines)
  serve --stdio                  the agent for VS Code (JSON-RPC)
  bridge --stdio                 the desktop app's account calls, with this CLI's session
  acp                            the agent for Zed, JetBrains and Neovim (Agent Client Protocol, on stdio)
  mcp list | add <name> -- <command> [args...] | add <name> --from <id> | approve <name> | remove <name> | token
                                 MCP servers behind the gateway's /mcp; each machine approves what it runs
  registry add <file> | list | remove <id>   provider, tool and MCP server manifests added on this device
                                 agent flags: [--cwd <dir>] [--model <name>] [--mode ask|auto|plan]

Signed out, only login, help and version work. Every command takes --json and --server <url>. Exit codes: 0 ok, 1 error, 2 usage, 3 sign-in needed,
4 quota or sync paused. Set CI=true to never prompt.`;

/**
 * Signed out, only sign-in, help and version work (ADR-049, R4). The bridge is the desktop app's way to sign in, and
 * it answers every other request signed out with a 401 itself.
 */
const OPEN_COMMANDS = new Set(['login', 'version', 'bridge']);

/** Returns the process exit code: an ExitCode, or the launched tool's own code for `launch`. */
const READS_SETTINGS = new Set(['providers', 'keys', 'models', 'profiles', 'mcp', 'setup', 'launch', 'chat']);

export async function runCli(argv: readonly string[], services: Services): Promise<number> {
  let ctx: Ctx | undefined;
  try {
    const args = parseArgs(argv);
    ctx = { services, args };
    const [command, action, target, ...rest] = args.positionals;
    if (!command || command === 'help' || has(args, 'help')) {
      services.io.out(HELP);
      return ExitCode.ok;
    }
    if (!OPEN_COMMANDS.has(command) && !(await sessionToken(services))) throw signInRequired();
    // Commands that show or use the settings read them first, at most every 10 minutes (ADR-042); offline, they
    // use what this machine has. Agents and the gateway's own commands don't: the gateway reads on demand.
    if (READS_SETTINGS.has(command)) {
      await pullSettings(ctx).catch(() => undefined);
      // And, once a day, this machine's usage totals for the dashboard (ADR-043).
      await uploadUsageIfDue(ctx).catch(() => undefined);
    }
    switch (command) {
      case 'login':
        await login(ctx);
        break;
      case 'logout':
        await logout(ctx);
        break;
      case 'whoami':
        await whoami(ctx);
        break;
      case 'providers':
        await providers(ctx, action, target);
        break;
      case 'keys':
        await keys(ctx, action, target);
        break;
      case 'models':
        await models(ctx, action, target);
        break;
      case 'catalog':
        await catalogCommand(ctx);
        break;
      case 'profiles':
        await profiles(ctx, action, target);
        break;
      case 'chat':
        await chat(
          ctx,
          [action, target, ...rest].filter((w): w is string => w !== undefined),
        );
        break;
      case 'code':
        await code(
          ctx,
          [action, target, ...rest].filter((w): w is string => w !== undefined),
        );
        break;
      case 'run':
        await run(
          ctx,
          [action, target, ...rest].filter((w): w is string => w !== undefined),
        );
        break;
      case 'serve':
        await serve(ctx);
        break;
      case 'acp':
        await acp(ctx);
        break;
      case 'bridge':
        await bridge(ctx);
        break;
      case 'mcp':
        await mcp(
          ctx,
          action,
          [target, ...rest].filter((w): w is string => w !== undefined),
        );
        break;
      case 'registry':
        await registry(
          ctx,
          action,
          [target, ...rest].filter((w): w is string => w !== undefined),
        );
        break;
      case 'gateway':
        if (action === 'autostart') await autostart(ctx);
        else await gateway(ctx, action);
        break;
      case 'setup':
        await setup(ctx, action);
        break;
      case 'launch':
        return await launch(
          ctx,
          action,
          [target, ...rest].filter((w): w is string => w !== undefined),
        );
      case 'tokens':
        await tokens(ctx, action, target);
        break;
      case 'sync':
        await sync(ctx);
        break;
      case 'doctor':
        await doctor(ctx);
        break;
      case 'usage':
        await usage(ctx);
        break;
      case 'stats':
        await stats(ctx);
        break;
      case 'logs':
        await logs(ctx, action, target);
        break;
      case 'apikey': {
        // The local API key for apps (ADR-050): shown again, or replaced with --rotate.
        const { base_url, key } = await localApiKey(services, { rotate: has(args, 'rotate') });
        emit(ctx, { base_url, key }, () => `Base URL: ${base_url}\nAPI key:  ${key}`);
        break;
      }
      case 'version':
        services.io.out(services.version);
        break;
      default:
        throw new CliError(`Unknown command '${command}'. Run \`codefree help\`.`, ExitCode.usage, 'usage');
    }
    return ExitCode.ok;
  } catch (error) {
    const cliError =
      error instanceof CliError
        ? error
        : new CliError(
            `Unexpected error: ${error instanceof Error ? error.message : String(error)}`,
            ExitCode.error,
            'internal',
          );
    if (cliError.reported) {
      // Already in the command's own output.
    } else if (ctx && has(ctx.args, 'json')) {
      services.io.out(JSON.stringify({ error: { code: cliError.code, message: cliError.message } }));
    } else {
      services.io.err(cliError.message);
    }
    return cliError.exitCode;
  }
}
