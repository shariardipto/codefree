// SPDX-License-Identifier: Apache-2.0
// Pairing a web page with the local gateway (doc/07-clients.md, Playground; doc/10-security.md, a web page attacking
// the local gateway). REVIEW REQUIRED.
//   1. The page asks: POST /pair/request (its Origin) → an id and a short code to show.
//   2. The user approves in the terminal (`codefree gateway pair`), which sees the origin and the code.
//   3. The page polls GET /pair/<id> from the same origin; once approved it gets a token, once.
// The token is bound to that origin: the gateway answers that origin's CORS requests, and only with its token. Nothing
// is allowed until the user approves, requests expire in two minutes, and only a few can wait at a time.
import { GatewayError } from './errors.js';

export interface PairRequest {
  id: string;
  origin: string;
  /** What the page shows and the terminal asks about, e.g. `K7QM-2XTB`. */
  code: string;
  expiresAt: number;
}

export type PairPoll = { state: 'pending' } | { state: 'approved'; token: string } | { state: 'gone' };

export interface Pairing {
  /** Origins with a paired token now. */
  origins(): Promise<readonly string[]>;
  request(origin: string, now: number): Promise<PairRequest>;
  poll(id: string, origin: string, now: number): Promise<PairPoll>;
  /** For `codefree gateway pair` (behind the local admin token). */
  pending(now: number): Promise<PairRequest[]>;
  approve(id: string, now: number): Promise<boolean>;
  deny(id: string): Promise<boolean>;
}

export const PAIR_TTL_MS = 2 * 60 * 1000;
export const MAX_PENDING = 5;
/** Crockford base32: no I, L, O or U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function code(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = Array.from(bytes, (b) => ALPHABET[b & 31]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** The desktop app's pages (apps/desktop, app://codefree): no website can have this origin. */
export const DESKTOP_ORIGIN = 'app://codefree';

/** A page origin that may ask: http(s), or the desktop app; never `null` (sandboxed frames, files). */
export function pairableOrigin(origin: string | null): origin is string {
  if (!origin || origin === 'null') return false;
  if (origin === DESKTOP_ORIGIN) return true;
  try {
    const url = new URL(origin);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin;
  } catch {
    return false;
  }
}

/**
 * Pending requests live in memory, in the running gateway. `mint` makes the origin's token (the CLI stores its hash
 * with the origin); `origins` lists the origins whose token isn't revoked.
 */
export class MemoryPairing implements Pairing {
  private readonly requests = new Map<
    string,
    PairRequest & { state: 'pending' | 'approved' | 'denied'; token?: string }
  >();

  constructor(
    private readonly store: {
      mint(origin: string, now: number): Promise<string>;
      origins(now: number): Promise<readonly string[]>;
    },
    private readonly now: () => number = Date.now,
  ) {}

  private sweep(now: number) {
    for (const [id, r] of this.requests) if (r.expiresAt <= now) this.requests.delete(id);
  }

  origins(): Promise<readonly string[]> {
    return this.store.origins(this.now());
  }

  async request(origin: string, now: number): Promise<PairRequest> {
    this.sweep(now);
    const waiting = [...this.requests.values()].filter((r) => r.state === 'pending');
    if (waiting.length >= MAX_PENDING)
      throw new GatewayError(
        'rate_limited',
        'Too many pairing requests are waiting. Try again in a couple of minutes.',
      );
    const request: PairRequest = {
      id: crypto.randomUUID(),
      origin,
      code: code(),
      expiresAt: now + PAIR_TTL_MS,
    };
    this.requests.set(request.id, { ...request, state: 'pending' });
    return request;
  }

  async poll(id: string, origin: string, now: number): Promise<PairPoll> {
    this.sweep(now);
    const r = this.requests.get(id);
    if (!r || r.origin !== origin || r.state === 'denied') return { state: 'gone' };
    if (r.state === 'pending') return { state: 'pending' };
    // Approved: the token goes to the page once, then the request is forgotten.
    this.requests.delete(id);
    return { state: 'approved', token: r.token as string };
  }

  async pending(now: number): Promise<PairRequest[]> {
    this.sweep(now);
    return [...this.requests.values()]
      .filter((r) => r.state === 'pending')
      .map(({ id, origin, code: c, expiresAt }) => ({ id, origin, code: c, expiresAt }));
  }

  async approve(id: string, now: number): Promise<boolean> {
    this.sweep(now);
    const r = this.requests.get(id);
    if (r?.state !== 'pending') return false;
    r.token = await this.store.mint(r.origin, now);
    r.state = 'approved';
    return true;
  }

  async deny(id: string): Promise<boolean> {
    const r = this.requests.get(id);
    if (r?.state !== 'pending') return false;
    r.state = 'denied';
    return true;
  }
}
