// SPDX-License-Identifier: Apache-2.0
// Cloudflare implementations (doc/12-repo.md, platform interfaces): SyncHub Durable Object + LiveHub.
import { DurableObject } from 'cloudflare:workers';
import { type LiveHub, type RateLimiter, type RateLimitResult, revMessage } from '../index.js';

export { systemClock as cloudflareClock, webRandom as cloudflareRandom } from '../index.js';

const DEVICE_HEADER = 'x-codefree-device';

/**
 * One instance per user (`idFromName(userId)`). Uses the WebSocket Hibernation API so idle sockets cost
 * no duration (doc/05-accounts-sync.md, live). Sockets are tagged with their device id, which survives
 * hibernation, unlike in-memory state.
 */
export class SyncHub extends DurableObject {
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const deviceId = request.headers.get(DEVICE_HEADER) ?? 'unknown';
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [deviceId]);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Ping every socket except the writer's. Returns how many sockets were pinged. */
  async notify(rev: number, exceptDeviceId?: string): Promise<number> {
    const message = revMessage(rev);
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (exceptDeviceId !== undefined && this.ctx.getTags(ws).includes(exceptDeviceId)) continue;
      try {
        ws.send(message);
        sent++;
      } catch {
        // Closed socket: the runtime removes it; never fail a notify.
      }
    }
    return sent;
  }

  /** Clients never send application messages (doc/05: protocol pings only). */
  override async webSocketMessage(): Promise<void> {}

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}

export class DurableObjectLiveHub implements LiveHub {
  constructor(private readonly namespace: DurableObjectNamespace<SyncHub>) {}

  private stub(userId: string) {
    return this.namespace.get(this.namespace.idFromName(userId));
  }

  async accept(request: Request, userId: string, deviceId: string): Promise<Response> {
    const headers = new Headers(request.headers);
    headers.set(DEVICE_HEADER, deviceId);
    return this.stub(userId).fetch(new Request(request.url, { method: 'GET', headers }));
  }

  async notify(userId: string, rev: number, exceptDeviceId?: string): Promise<void> {
    await this.stub(userId).notify(rev, exceptDeviceId);
  }
}

/** The Workers rate-limit binding (wrangler `ratelimits`). */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * RateLimiter over a Workers rate-limit binding. The binding's limit and period are fixed in the Wrangler config, so
 * the `limit` and `windowSeconds` passed to hit() must match it; the caller's config test checks that. Counts are
 * per Cloudflare location and approximate, which suits burst protection, not exact quotas (Q4, doc/15).
 */
export class BindingRateLimiter implements RateLimiter {
  constructor(private readonly binding: RateLimitBinding) {}

  async hit(key: string, _limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const { success } = await this.binding.limit({ key });
    // The binding doesn't report what is left, so `remaining` is unknown (-1) when allowed.
    return success
      ? { allowed: true, remaining: -1, retryAfterSeconds: 0 }
      : { allowed: false, remaining: 0, retryAfterSeconds: windowSeconds };
  }
}
