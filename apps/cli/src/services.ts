// SPDX-License-Identifier: Apache-2.0
// Everything a command needs, injected: the binary passes real implementations, tests pass in-memory ones.
import type { ClientDb } from '@codefree/db/client';
import type { CliIo } from './io.js';
import type { SecretStore } from './secrets.js';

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
  gatewayHost?: GatewayHost;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
