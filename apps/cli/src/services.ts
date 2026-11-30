// SPDX-License-Identifier: Apache-2.0
// Everything a command needs, injected: the binary passes real implementations, tests pass in-memory ones.
import type { ClientDb } from '@codefree/db/client';
import type { CliIo } from './io.js';
import type { Exec, SecretStore } from './secrets.js';

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Runs the local gateway (the binary uses Bun.serve; tests don't start a server). */
export interface GatewayHost {
  start(options: { port: number; background: boolean }): Promise<{ pid?: number; port: number }>;
  stop(): Promise<boolean>;
}

export interface Services {
  io: CliIo;
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  secrets: SecretStore;
  /** The client database, migrated. */
  db(): Promise<ClientDb>;
  clock: Clock;
  version: string;
  platform: string;
  /** The user's home folder, for tool configs (~). */
  home: string;
  /** How to run this CLI again: for autostart and the background gateway. */
  selfCommand: string[];
  gatewayHost?: GatewayHost;
  /** Runs a tool in the foreground and returns its exit code (`launch`). */
  spawn?: (command: string, args: string[], env: Record<string, string>) => Promise<number>;
  /** Runs a short system command (`gateway autostart`). */
  exec?: Exec;
  /** Opens the live-sync WebSocket with these headers (a running gateway; src/live.ts). */
  openSocket?: (url: string, headers: Record<string, string>) => import('@codefree/sync').LiveSocket;
  /** The folder the command runs in: the agent's default workspace. */
  cwd?: string;
  /** Line-based stdin and stdout for `serve --stdio`. Nothing else may write to stdout while it runs. */
  stdio?: { lines: AsyncIterable<string>; write(text: string): void };
  /** Catalog keys to trust instead of the built-in ones. Tests only; the binary never sets it. */
  catalogKeys?: readonly string[];
  /** MCP server manifests to use instead of the registry's. Tests only; the binary never sets it. */
  mcpManifests?: readonly import('@codefree/registry').McpManifest[];
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
