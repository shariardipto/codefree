// SPDX-License-Identifier: Apache-2.0
// The client's IP address, for rate limits (doc/10-security.md). REVIEW REQUIRED.
// Exactly one header is trusted. On Workers it is Cloudflare's `cf-connecting-ip`, which Cloudflare always sets
// itself. On Node it is CLIENT_IP_HEADER: the Node entry deletes any copy the client sent and sets it from the
// socket, or from the header the operator's own reverse proxy writes. Nothing a client sends is ever trusted.

export const WORKERS_CLIENT_IP_HEADER = 'cf-connecting-ip';
export const CLIENT_IP_HEADER = 'x-codefree-client-ip';

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV6 = /^[0-9a-f:]+(?:%[\w.-]+)?$/i;

export function isIpAddress(value: string): boolean {
  if (IPV4.test(value)) return true;
  if (!value.includes(':') || !IPV6.test(value)) return false;
  // IPv4-mapped forms such as ::ffff:192.0.2.1 end in a dotted quad.
  return value.split(':').length <= 8;
}

/**
 * The client IP from the header a trusted reverse proxy wrote. For x-forwarded-for that is the last entry: the
 * hop the operator's proxy appended. Earlier entries came from the client and are ignored.
 */
export function clientIpFromProxyHeader(value: string | null, headerName: string): string | undefined {
  if (!value) return undefined;
  const candidate = headerName.toLowerCase() === 'x-forwarded-for' ? value.split(',').at(-1) : value;
  const ip = candidate?.trim();
  return ip && isIpAddress(ip) ? ip : undefined;
}

/** A copy of `request` whose CLIENT_IP_HEADER is exactly `ip` (or absent). The body is carried over. */
export function withClientIp(request: Request, ip: string | undefined): Request {
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  return new Request(request, { headers });
}
