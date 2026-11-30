// SPDX-License-Identifier: Apache-2.0
// The `codefree` command (doc/07-clients.md, CLI): parse, dispatch, map errors to exit codes.
import { has, parseArgs } from './args.js';
import { lock, login, logout, unlock, whoami } from './commands/account.js';
import { acp, code, run, serve } from './commands/agent.js';
import { bridge } from './commands/bridge.js';
import type { Ctx } from './commands/common.js';
import { catalogCommand, models, profiles, providers, sync, tokens, usage } from './commands/data.js';
import { mcp } from './commands/mcp.js';
import { registry } from './commands/registry.js';
import { chat, doctor, gateway } from './commands/run.js';
import { CliError, ExitCode } from './errors.js';
import type { Services } from './services.js';
import { autostart, launch, setup } from './setup/commands.js';

export const HELP = `codefree: your AI keys, connected once, usable everywhere.

  login [--name <device>]        sign in (opens the browser)       logout
                                 after local mode: [--merge] [--prefer local|server] uploads this machine's setup
  whoami                         who is signed in                  unlock [--recovery-key] / lock
  providers add <id> [--key-stdin] [--base-url <url>] [--model <id>] [--embedding <id>] [--local]
  providers list | test <id> | remove <id>
  models                         profiles list | add <name> --model <id> [--mode auto] | remove <name>
  chat "<message>" [--model <name>]
  gateway start [--background] | stop | status | autostart [--off]   [--port 4141]
  gateway pair [--code <code> [--origin <origin>]]   let a web page (the Playground) use the gateway; it shows the code
  setup <tool> [--profile <name>] [--dry-run] [--autostart]   launch <tool> [-- tool args]
                                 tools: claude-code, codex, continue, aider, cline, generic
  tokens list | revoke <id>      sync     doctor     usage [--days 7]     catalog [--refresh]
  code [task]                    the coding agent, in this folder: asks before edits, Undo all at the end
  run "<task>" [--allow-edits] [--allow-commands safe|all]   one task, no questions (--json: events as lines)
  serve --stdio                  the agent for VS Code (JSON-RPC)
  bridge --stdio                 the desktop app's account calls, with this CLI's session
  acp                            the agent for Zed, JetBrains and Neovim (Agent Client Protocol, on stdio)
  mcp list | add <name> -- <command> [args...] | add <name> --from <id> | approve <name> | remove <name> | token
                                 MCP servers behind the gateway's /mcp; each machine approves what it runs
  registry add <file> | list | remove <id>   provider, tool and MCP server manifests added on this device
                                 agent flags: [--cwd <dir>] [--model <name>] [--mode ask|auto|plan]

Without an account, keys stay on this machine (local mode). Every command takes --json and --server <url>. Exit codes: 0 ok, 1 error, 2 usage, 3 sign-in or unlock needed,
4 quota or sync paused. Set CI=true to never prompt.`;

/** Returns the process exit code: an ExitCode, or the launched tool's own code for `launch`. */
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
      case 'unlock':
        await unlock(ctx);
        break;
      case 'lock':
        await lock(ctx);
        break;
      case 'providers':
        await providers(ctx, action, target);
        break;
      case 'models':
        await models(ctx);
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
