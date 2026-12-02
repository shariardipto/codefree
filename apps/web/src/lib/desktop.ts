// SPDX-License-Identifier: Apache-2.0
// The web UI inside the desktop app (doc/07-clients.md, desktop). The app's preload gives the page
// `window.codefreeDesktop`; in a browser there is none. The desktop signs in through the codefree CLI, so its
// session is the CLI's: it syncs, but managing devices and the account stays on the web (doc/05, device sessions).

export interface DesktopStatus {
  app: string;
  cli: { version: string } | { error: string };
  signedIn: boolean;
  /** The local gateway, as the app sees it on this computer. */
  gateway: { running: boolean; port: number };
}

export type DesktopSignIn = { url: string; code: string } | { signedIn: true } | { error: string };

export interface DesktopBridge {
  status(): Promise<DesktopStatus>;
  signIn(): Promise<DesktopSignIn>;
  /** The local API key for apps (ADR-050), or null signed out; `rotate` replaces it. Desktop app only. */
  apiKey?(rotate?: boolean): Promise<{ base_url: string; key: string } | null>;
  /** This computer's analytics and request log (ADR-051). Desktop app only. */
  analytics?(range: string): Promise<Partial<DeviceAnalyticsView> & { error?: unknown }>;
  logs?(filter: Record<string, unknown>): Promise<{ rows?: DeviceLogRow[]; error?: unknown }>;
  logPrompts?(on: boolean): Promise<unknown>;
  /** Each coding tool on this computer, and Connect and Undo (ADR-050). Desktop app only. */
  agents?(): Promise<{ tools?: AgentStatus[]; error?: unknown }>;
  agent?(
    action: 'connect' | 'undo',
    tool: string,
  ): Promise<{
    fields?: Record<string, string>;
    path?: string;
    backup?: string | null;
    restored?: string;
    removed?: string;
    body?: string;
  }>;
  /** Each free model's health on this computer (ADR-050). Desktop app only. */
  health?(): Promise<{ saved_at: string | null; models: ModelHealth[] } | null>;
  /** One short request to a model from this computer. Desktop app only. */
  testModel?(
    model: string,
    connection?: string,
  ): Promise<{ ok: boolean; model: string; latency_ms?: number; error?: string }>;
}

export interface ModelHealth {
  connection: string;
  provider: string;
  model: string;
  state: 'healthy' | 'untested' | 'resting' | 'failing' | 'off';
  until?: string;
  reason?: string;
  successes: number;
  failures: number;
  ttft_ms?: number;
}

/** The desktop app's bridge, or null in a browser. */
export function desktopBridge(): DesktopBridge | null {
  return (globalThis as { codefreeDesktop?: DesktopBridge }).codefreeDesktop ?? null;
}

/** How often the sign-in screen asks the app whether the CLI signed in: a local call, never to the server. */
export const SIGN_IN_POLL_MS = 1500;

export interface AgentStatus {
  id: string;
  name: string;
  kind: string;
  installed: boolean | null;
  connected: boolean;
}

export interface DeviceTotals {
  requests: number;
  failures: number;
  success_rate: number | null;
  input_tokens: number;
  output_tokens: number;
  latency_p50: number | null;
  latency_p95: number | null;
  ttft_p50: number | null;
  ttft_p95: number | null;
}

export interface DeviceGroup extends DeviceTotals {
  key: string;
}

export interface DeviceAnalyticsView {
  range: string;
  totals: DeviceTotals;
  by_provider: DeviceGroup[];
  by_model: DeviceGroup[];
  by_tool: DeviceGroup[];
  series: Array<{ label: string; requests: number; failures: number; tokens: number }>;
  /** Whether this computer's log keeps prompts. */
  prompts: boolean;
}

export interface DeviceLogRow {
  at: string;
  tool: string | null;
  requested: string | null;
  provider: string;
  model: string;
  status: number | null;
  error_kind: string | null;
  error: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  ttft_ms: number | null;
  route: string | null;
  prompt: string | null;
}
