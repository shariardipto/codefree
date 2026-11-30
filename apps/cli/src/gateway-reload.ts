// SPDX-License-Identifier: Apache-2.0
// Tells a running gateway on this machine to read its routes again after a change here (doc/04-gateway.md, /local).
// Changes from other devices arrive by live ping, but the sync hub never pings the device that made a change, and
// the CLI, its gateway and the desktop app (through `codefree bridge`) are one device. Best effort: with no gateway,
// no admin token (no gateway ever ran here), or no answer within a second, nothing happens.
import type { Services } from './services.js';

export async function reloadGateway(services: Services): Promise<boolean> {
  const admin = await services.secrets.get('gateway-admin').catch(() => undefined);
  if (!admin) return false;
  const port = Number(services.env.CODEFREE_GATEWAY_PORT ?? 4141);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return false;
  try {
    const res = await services.fetch(`http://127.0.0.1:${port}/local/reload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin}`, host: `127.0.0.1:${port}` },
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
