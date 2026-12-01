// SPDX-License-Identifier: Apache-2.0
// The desktop app's tray (doc/07-clients.md, desktop): the gateway's status, start and stop (through the CLI), the
// window, the chat through the local gateway, and quit. Whether the gateway runs is checked on this computer
// only: it answers on its port, or it doesn't.
import type { MenuItemConstructorOptions } from 'electron';

export const DEFAULT_GATEWAY_PORT = 4141;

/** Today's numbers on this computer (the CLI's `stats`). */
export interface TrayStats {
  requests: number;
  failures: number;
  input_tokens: number;
  output_tokens: number;
  success_rate: number | null;
  last_model: string | null;
}

export interface GatewayState {
  running: boolean;
  port: number;
  /** Starting or stopping: the item waits. */
  busy: boolean;
  /** Today's numbers, once signed in. */
  stats?: TrayStats;
}

export interface TrayActions {
  start(): void;
  stop(): void;
  open(): void;
  chat(): void;
  /** Copies the local API key for apps. */
  copyKey(): void;
  /** Replaces it: apps using the old one stop working. */
  newKey(): void;
  quit(): void;
}

const count = (n: number) => n.toLocaleString('en');

/** The tray's live lines: today's requests and tokens, the success rate, and the last model used. */
export function statsLines(stats: TrayStats | undefined): string[] {
  if (!stats) return [];
  const lines = [
    `Today: ${count(stats.requests)} requests, ${count(stats.input_tokens + stats.output_tokens)} tokens`,
  ];
  if (stats.success_rate !== null) lines.push(`Success rate: ${Math.round(stats.success_rate * 100)}%`);
  if (stats.last_model) lines.push(`Last model: ${stats.last_model}`);
  return lines;
}

/** The gateway's port, as the CLI picks it: CODEFREE_GATEWAY_PORT, else 4141. */
export function gatewayPort(env: Readonly<Record<string, string | undefined>>): number {
  const port = Number(env.CODEFREE_GATEWAY_PORT ?? DEFAULT_GATEWAY_PORT);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : DEFAULT_GATEWAY_PORT;
}

/**
 * Whether the gateway answers on `port`. Without the admin token it refuses with its own JSON error, which is
 * enough: anything else (nothing listening, another program) counts as not running.
 */
export async function gatewayRunning(port: number, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/local/status`, { signal: AbortSignal.timeout(2000) });
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return res.ok || (res.status === 401 && typeof body?.error === 'object' && body.error !== null);
  } catch {
    return false;
  }
}

export function trayMenu(state: GatewayState, actions: TrayActions): MenuItemConstructorOptions[] {
  return [
    {
      label: state.busy
        ? 'Gateway: working…'
        : state.running
          ? `Gateway: running on port ${state.port}`
          : 'Gateway: stopped',
      enabled: false,
    },
    state.running
      ? { label: 'Stop the gateway', click: actions.stop, enabled: !state.busy }
      : { label: 'Start the gateway', click: actions.start, enabled: !state.busy },
    ...statsLines(state.stats).map((label): MenuItemConstructorOptions => ({ label, enabled: false })),
    { type: 'separator' },
    { label: 'Copy the API key for apps', click: actions.copyKey, enabled: state.stats !== undefined },
    { label: 'New API key for apps', click: actions.newKey, enabled: state.stats !== undefined },
    { type: 'separator' },
    { label: 'Open Codefree', click: actions.open },
    { label: 'Open the chat', click: actions.chat },
    { type: 'separator' },
    { label: 'Quit Codefree', click: actions.quit },
  ];
}
