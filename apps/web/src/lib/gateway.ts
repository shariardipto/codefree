// SPDX-License-Identifier: Apache-2.0
// The Playground through the local gateway (doc/07-clients.md, Playground; doc/04-gateway.md, Pairing). The page
// asks the gateway on 127.0.0.1, shows a code the user types into `codefree gateway pair`, and collects a token that
// works only from this origin. The token stays in this browser, encrypted with the vault key, and is never synced.
// Requests go from the browser to the user's own computer, then to the provider (R1).
import type { ProviderEndpoint } from '@codefree/adapters';
import { decryptItem, encryptItem, fromBase64Url, toBase64Url } from '@codefree/crypto';
import type { ItemKeys } from '@codefree/sync';
import { clientIdb } from './store.js';

export const DEFAULT_GATEWAY_PORT = 4141;
/** The paired gateway's id among the Playground's sources (lib/playground.ts, Source). */
export const GATEWAY_SOURCE = 'gateway';
/** Loopback by address, not by name: the CSP's connect-src allows exactly this host. */
const HOST = '127.0.0.1';
/** How often the page asks whether the user approved: local requests, never to Codefree's servers. */
export const POLL_MS = 1500;

export interface Pairing {
  port: number;
  token: string;
}

export interface PairAsk {
  id: string;
  code: string;
  expiresAt: number;
}

export type PairState = { state: 'pending' } | { state: 'approved'; token: string } | { state: 'gone' };

/**
 * Chrome and Edge ask before a site reaches apps on the user's own computer (Local Network Access; Q10). A "no"
 * blocks every request before it leaves the browser. The permission's name differs between versions.
 */
async function blockedByBrowser(): Promise<boolean> {
  for (const name of ['loopback-network', 'local-network-access', 'local-network']) {
    try {
      const status = await navigator.permissions.query({ name } as unknown as PermissionDescriptor);
      return status.state === 'denied';
    } catch {
      // not a permission this browser knows
    }
  }
  return false;
}

export class GatewayUnreachable extends Error {
  override readonly name = 'GatewayUnreachable';
}

async function unreachable(port: number, paired: boolean): Promise<GatewayUnreachable> {
  if (await blockedByBrowser())
    return new GatewayUnreachable(
      "Your browser blocks this site from reaching apps on this computer. Allow local network access in this site's " +
        'settings, then try again.',
    );
  return new GatewayUnreachable(
    paired
      ? `Can't reach the gateway on port ${port}, or it no longer accepts this page. Start it with ` +
          '`codefree gateway start`, or unpair and pair again.'
      : `Can't reach the gateway on port ${port}. Start it with \`codefree gateway start\`. If your browser asks to ` +
          'let this site reach apps on this computer, allow it.',
  );
}

export const gatewayBase = (port: number) => `http://${HOST}:${port}`;

export function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65_535;
}

async function call(port: number, path: string, init: RequestInit = {}, paired = false): Promise<Response> {
  try {
    return await fetch(`${gatewayBase(port)}${path}`, { ...init, credentials: 'omit', cache: 'no-store' });
  } catch {
    // A refused page gets no CORS answer, so the browser can't tell it from a stopped gateway.
    throw await unreachable(port, paired);
  }
}

async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  return body?.error?.message ?? `The gateway answered HTTP ${res.status}.`;
}

/** Step 1: ask. The page shows the code; the gateway allows nothing yet. */
export async function askToPair(port: number): Promise<PairAsk> {
  const res = await call(port, '/pair/request', { method: 'POST' });
  if (!res.ok) throw new Error(await errorOf(res));
  const body = (await res.json()) as { id: string; code: string; expires_at: number };
  return { id: body.id, code: body.code, expiresAt: body.expires_at };
}

/** Step 3: has the user typed the code? The token comes once. */
export async function pairState(port: number, id: string): Promise<PairState> {
  const res = await call(port, `/pair/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(await errorOf(res));
  return (await res.json()) as PairState;
}

/** The model names the gateway takes: profiles (`codefree/<name>`) and the models it routes. */
export async function gatewayModels(pairing: Pairing): Promise<string[]> {
  const res = await call(
    pairing.port,
    '/v1/models',
    { headers: { authorization: `Bearer ${pairing.token}` } },
    true,
  );
  if (res.status === 401 || res.status === 403)
    throw new Error("The gateway refused this page's token. Unpair, then pair again.");
  if (!res.ok) throw new Error(await errorOf(res));
  const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
  return (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string');
}

/** The gateway speaks OpenAI Chat; the Playground's adapters do the rest. */
export function gatewayEndpoint(pairing: Pairing): ProviderEndpoint {
  return { protocol: 'openai-chat', baseUrl: `${gatewayBase(pairing.port)}/v1`, auth: { type: 'bearer' } };
}

// ---------------------------------------------------------------------------------------------------------------
// This browser only, encrypted with the vault key, like the Playground's history.

const ROW = 'gateway_pairing';
const ctx = (keys: ItemKeys) => ({ userId: keys.userId, itemId: ROW, keyVersion: keys.keyVersion });

export async function savePairing(keys: ItemKeys, pairing: Pairing): Promise<void> {
  const sealed = await encryptItem(keys.key, ctx(keys), { kind: ROW, schema_version: 1, data: pairing });
  await (await clientIdb()).put('meta', { key: ROW, value: toBase64Url(sealed) });
}

export async function loadPairing(keys: ItemKeys): Promise<Pairing | null> {
  const row = await (await clientIdb()).get('meta', ROW);
  if (typeof row?.value !== 'string') return null;
  try {
    const item = await decryptItem(keys.key, ctx(keys), fromBase64Url(row.value));
    const data = item.data as Pairing;
    return validPort(data.port) && typeof data.token === 'string' ? data : null;
  } catch {
    return null; // saved under another account or vault key
  }
}

export async function forgetPairing(): Promise<void> {
  await (await clientIdb()).delete('meta', ROW);
}
