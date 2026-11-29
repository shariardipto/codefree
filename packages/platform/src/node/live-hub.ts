// SPDX-License-Identifier: Apache-2.0
// The live hub for the Docker server (doc/05-accounts-sync.md, live updates; doc/12-repo.md, platform interfaces):
// the in-process counterpart of the SyncHub Durable Object. Node's HTTP server raises WebSocket upgrades as an
// `upgrade` event that never reaches the app, so the hub takes them there, checks the session the same way as any
// API call, and keeps each user's sockets in memory. Clients send nothing; protocol pings keep sockets alive.
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { type WebSocket, WebSocketServer } from 'ws';
import { type LiveHub, revMessage } from '../index.js';

export interface LiveIdentity {
  userId: string;
  deviceId: string;
}

interface Entry {
  ws: WebSocket;
  deviceId: string;
}

export class NodeLiveHub implements LiveHub {
  private readonly users = new Map<string, Set<Entry>>();
  // Clients never send application messages, so anything over a tiny frame is refused.
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  /** Takes WebSocket upgrades for `path` on `server`. `identify` returns null for a bad or missing session. */
  attach(server: Server, path: string, identify: (request: Request) => Promise<LiveIdentity | null>): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.upgrade(req, socket, head, path, identify);
    });
  }

  private async upgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    path: string,
    identify: (request: Request) => Promise<LiveIdentity | null>,
  ): Promise<void> {
    const refuse = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== path) return refuse('404 Not Found');
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(', '));
    }
    let who: LiveIdentity | null = null;
    try {
      who = await identify(new Request(`http://localhost${url.pathname}`, { headers }));
    } catch {
      who = null;
    }
    if (!who) return refuse('401 Unauthorized');
    const identity = who;
    this.wss.handleUpgrade(req, socket, head, (ws) => this.add(identity, ws));
  }

  private add({ userId, deviceId }: LiveIdentity, ws: WebSocket): void {
    let sockets = this.users.get(userId);
    if (!sockets) {
      sockets = new Set();
      this.users.set(userId, sockets);
    }
    const entry: Entry = { ws, deviceId };
    sockets.add(entry);
    ws.on('close', () => {
      sockets.delete(entry);
      if (sockets.size === 0) this.users.delete(userId);
    });
    ws.on('error', () => ws.terminate());
  }

  /** On Node the upgrade never reaches the route; a plain GET there gets this. */
  async accept(): Promise<Response> {
    return new Response('Expected a WebSocket upgrade', { status: 426 });
  }

  async notify(userId: string, rev: number, exceptDeviceId?: string): Promise<void> {
    const message = revMessage(rev);
    for (const { ws, deviceId } of this.users.get(userId) ?? []) {
      if (deviceId === exceptDeviceId || ws.readyState !== ws.OPEN) continue;
      try {
        ws.send(message);
      } catch {
        // A closing socket: never fail a push over it.
      }
    }
  }

  /** How many sockets a user has open (for tests and diagnostics). */
  connections(userId: string): number {
    return this.users.get(userId)?.size ?? 0;
  }

  close(): void {
    for (const sockets of this.users.values()) for (const { ws } of sockets) ws.terminate();
    this.users.clear();
    this.wss.close();
  }
}
