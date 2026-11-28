// SPDX-License-Identifier: Apache-2.0
// SSRF guard for custom and local endpoints (doc/04-gateway.md, custom and local endpoints). REVIEW REQUIRED.
//  - Cloud metadata and unspecified addresses are always blocked.
//  - Loopback, private and link-local addresses only pass for endpoints the user added as local.
//  - Hostnames are resolved and every address is checked, right before each call (DNS can change).

export type AddressClass =
  | 'public'
  | 'loopback'
  | 'private'
  | 'link-local'
  | 'metadata'
  | 'unspecified'
  | 'invalid';

const METADATA = new Set(['169.254.169.254', 'fd00:ec2::254', '100.100.100.200']);

function ipv4(text: string): number[] | undefined {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : undefined;
}

function classifyV4([a, b]: number[]): AddressClass {
  if (a === undefined || b === undefined) return 'invalid';
  if (a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return 'private';
  }
  if (a === 169 && b === 254) return 'link-local';
  return 'public';
}

/** Classifies an IP literal (IPv4, or IPv6 with or without brackets). Hostnames are 'invalid'. */
export function classifyAddress(address: string): AddressClass {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA.has(ip)) return 'metadata';
  const v4 = ipv4(ip);
  if (v4) return classifyV4(v4);
  if (!ip.includes(':') || !/^[0-9a-f:.]+$/.test(ip)) return 'invalid';
  if (ip === '::' || ip === '::0') return 'unspecified';
  if (ip === '::1') return 'loopback';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)?.[1];
  if (mapped) return classifyAddress(mapped);
  if (/^f[cd]/.test(ip)) return 'private';
  if (/^fe[89ab]/.test(ip)) return 'link-local';
  return 'public';
}

export type ResolveHost = (hostname: string) => Promise<string[]>;

export class UrlBlockedError extends Error {
  override readonly name = 'UrlBlockedError';
}

/**
 * Throws UrlBlockedError unless `url` may be fetched. `allowPrivate` is true only for endpoints the user added as
 * local. Without `resolve`, hostnames pass only for public use (the runtime resolves them).
 */
export async function assertUrlAllowed(
  url: string,
  options: { allowPrivate: boolean; resolve?: ResolveHost },
): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UrlBlockedError(`Not a valid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new UrlBlockedError(`Only http and https endpoints are allowed, not ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password)
    throw new UrlBlockedError('Endpoint URLs may not contain credentials.');
  const host = parsed.hostname;
  const literal = classifyAddress(host);
  const addresses =
    literal !== 'invalid'
      ? [host]
      : host === 'localhost' || host.endsWith('.localhost')
        ? ['127.0.0.1']
        : options.resolve
          ? await options.resolve(host)
          : [];
  for (const address of addresses) {
    const kind = classifyAddress(address);
    if (kind === 'metadata' || kind === 'unspecified' || kind === 'invalid') {
      throw new UrlBlockedError(`${host} resolves to a blocked address (${kind}).`);
    }
    if (kind !== 'public' && !options.allowPrivate) {
      throw new UrlBlockedError(`${host} is a ${kind} address. Add it as a local endpoint to use it.`);
    }
  }
}
