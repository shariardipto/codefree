// SPDX-License-Identifier: Apache-2.0
// One of the user's MCP servers, run over stdio for the gateway (ADR-027). REVIEW REQUIRED.
// Started on first use, not before: the hub only creates one for a config this device approved. Its environment is
// this machine's, without Codefree's own variables (CODEFREE_*: passphrases, tokens), plus the config's.
// It stops with its whole process tree.
import { type ChildProcess, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { readLines } from '@codefree/agent';
import { type McpCallResult, McpClient, type McpSource, type McpTool } from '@codefree/gateway-core';
import type { McpServerData } from '@codefree/sync';
import { expand } from './config.js';

export interface Machine {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: string;
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * Windows: a command without an extension is found through PATH and PATHEXT. A .cmd or .bat launcher (npx, for
 * one) only runs through cmd.exe, so its arguments are quoted, and refused if cmd.exe would read them as syntax.
 */
function windowsLaunch(command: string, args: string[], env: Machine['env']) {
  const exts = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const dirs = (env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  const file = /\.[A-Za-z]+$/.test(command)
    ? command
    : dirs.flatMap((dir) => exts.map((ext) => join(dir, command + ext.toLowerCase()))).find(isFile);
  if (!file || !/\.(cmd|bat)$/i.test(file)) return { command: file ?? command, args, shell: false };
  for (const arg of args)
    if (/["%^&|<>!\r\n]/.test(arg)) throw new Error(`${arg} can't be passed through cmd.exe to ${command}.`);
  return { command: `"${file}"`, args: args.map((a) => (/[\s,;=]/.test(a) ? `"${a}"` : a)), shell: true };
}

export class StdioServer implements McpSource {
  readonly name: string;
  private child?: ChildProcess;
  private client?: Promise<McpClient>;
  private cached?: McpTool[];
  private errors = '';

  constructor(
    private readonly data: McpServerData,
    private readonly machine: Machine,
    private readonly clientInfo: { name: string; version: string },
  ) {
    this.name = data.name;
  }

  private connect(): Promise<McpClient> {
    if (!this.client) {
      const started = this.start();
      this.client = started;
      started.catch(() => {
        if (this.client === started) this.stop();
      });
    }
    return this.client;
  }

  private async start(): Promise<McpClient> {
    const { machine } = this;
    let command = expand(this.data.command, machine);
    let args = this.data.args.map((a) => expand(a, machine));
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(machine.env))
      if (value !== undefined && !/^CODEFREE_/i.test(name)) env[name] = value;
    for (const [name, value] of Object.entries(this.data.env ?? {})) env[name] = expand(value, machine);
    let shell = false;
    if (machine.platform === 'win32') ({ command, args, shell } = windowsLaunch(command, args, env));
    this.errors = '';
    const child = spawn(command, args, {
      env,
      cwd: machine.home,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell,
      // Its own process group on POSIX, so stop() takes the whole tree.
      detached: machine.platform !== 'win32',
    });
    this.child = child;
    child.on('error', (error) => {
      this.errors += `Couldn't start ${this.data.command}: ${error.message}\n`;
    });
    // Writing to a server that already exited fails here, not in the process: the read loop reports it.
    child.stdin?.on('error', () => {});
    child.stderr?.on('data', (chunk: Buffer) => {
      this.errors = (this.errors + chunk.toString('utf8')).slice(-4000);
    });
    const client = new McpClient(
      {
        send: (message) => {
          child.stdin?.write(`${message}\n`);
        },
        messages: readLines(child.stdout as AsyncIterable<Uint8Array>),
      },
      { timeoutMs: 60_000, describe: () => this.errors },
    );
    // If it exits, the next use starts it again.
    void client.finished.then(() => {
      if (this.child === child) {
        this.child = undefined;
        this.client = undefined;
        this.cached = undefined;
      }
    });
    await client.initialize(this.clientInfo);
    return client;
  }

  async tools(signal?: AbortSignal): Promise<McpTool[]> {
    if (!this.cached) this.cached = await (await this.connect()).listTools(signal);
    return this.cached;
  }

  async call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    return (await this.connect()).callTool(tool, args, signal);
  }

  /** Stops the server and everything it started. */
  stop(): void {
    const child = this.child;
    this.child = undefined;
    this.client = undefined;
    this.cached = undefined;
    if (!child?.pid || child.exitCode !== null) return;
    if (process.platform === 'win32')
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
  }
}
