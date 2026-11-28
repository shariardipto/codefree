// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  authRouteRule,
  CLIENT_IP_HEADER,
  clientIpFromProxyHeader,
  describeDevice,
  permissionsFor,
  scopesFor,
  withClientIp,
} from '../src/index.js';

describe('permissions', () => {
  it('web sessions may do everything; CLI, IDE and desktop sessions sync and read the device list', () => {
    expect([...permissionsFor('web')].sort()).toEqual([
      'account:delete',
      'account:read',
      'account:write',
      'devices:manage',
      'devices:read',
      'sync',
    ]);
    for (const kind of ['cli', 'vscode', 'desktop', undefined] as const) {
      expect([...permissionsFor(kind)].sort(), String(kind)).toEqual(['devices:read', 'sync']);
    }
    expect(scopesFor('web')).toEqual(['account', 'devices', 'sync']);
    expect(scopesFor('cli')).toEqual(['devices', 'sync']);
  });

  it('exposes only the Better Auth routes Codefree uses, each with its requirement', () => {
    expect(authRouteRule('POST', '/sign-in/social')).toBe('public');
    expect(authRouteRule('GET', '/callback/github')).toBe('public');
    expect(authRouteRule('GET', '/callback/google')).toBe('public');
    expect(authRouteRule('POST', '/device/code')).toBe('public');
    expect(authRouteRule('POST', '/device/token')).toBe('public');
    expect(authRouteRule('POST', '/sign-out')).toBe('session');
    expect(authRouteRule('GET', '/device')).toBe('devices:manage');
    expect(authRouteRule('POST', '/device/approve')).toBe('devices:manage');
    expect(authRouteRule('POST', '/device/deny')).toBe('devices:manage');
    expect(authRouteRule('POST', '/unlink-account')).toBe('account:write');
    for (const [method, path] of [
      ['POST', '/sign-up/email'],
      ['POST', '/sign-in/email'],
      ['POST', '/revoke-sessions'],
      ['POST', '/delete-user'],
      ['POST', '/update-user'],
      ['GET', '/callback/evil'],
      ['GET', '/sign-in/social'],
      ['GET', '/device/approve'],
    ]) {
      expect(authRouteRule(method as string, path as string), `${method} ${path}`).toBeUndefined();
    }
  });
});

describe('describeDevice', () => {
  it.each([
    [
      'web',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Chrome on Windows',
      'Windows',
    ],
    [
      'web',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      'Safari on macOS',
      'macOS',
    ],
    [
      'web',
      'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      'Firefox on Linux',
      'Linux',
    ],
    [
      'web',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
      'Edge on Windows',
      'Windows',
    ],
    ['cli', 'codefree-cli/0.1.0 (win32; x64)', 'Codefree CLI on Windows', 'Windows'],
    ['cli', 'codefree-cli/0.1.0 (darwin; arm64)', 'Codefree CLI on macOS', 'macOS'],
    ['vscode', 'codefree-vscode/0.1.0 (linux; x64)', 'VS Code on Linux', 'Linux'],
    ['web', undefined, 'Browser', null],
    ['desktop', '', 'Codefree Desktop', null],
  ] as const)('%s: %s', (kind, userAgent, name, platform) => {
    expect(describeDevice({ kind, userAgent })).toEqual({ name, platform });
  });

  it('prefers a name the client chose, cleaned and capped', () => {
    expect(
      describeDevice({
        kind: 'cli',
        userAgent: 'codefree-cli/0.1.0 (linux; x64)',
        name: '  work\u0007 laptop ',
      }),
    ).toEqual({ name: 'work laptop', platform: 'Linux' });
    expect(describeDevice({ kind: 'cli', name: 'x'.repeat(200) }).name).toHaveLength(64);
    expect(describeDevice({ kind: 'cli', name: '   ' }).name).toBe('Codefree CLI');
  });
});

describe('client IP', () => {
  it('takes the hop the operator proxy added: the last x-forwarded-for entry', () => {
    expect(clientIpFromProxyHeader('203.0.113.9, 10.0.0.2', 'x-forwarded-for')).toBe('10.0.0.2');
    expect(clientIpFromProxyHeader(' 2001:db8::1 ', 'x-real-ip')).toBe('2001:db8::1');
    expect(clientIpFromProxyHeader('not-an-ip', 'x-real-ip')).toBeUndefined();
    expect(clientIpFromProxyHeader(null, 'x-forwarded-for')).toBeUndefined();
  });

  it('replaces whatever the client claimed with the address the server saw', async () => {
    const spoofed = new Request('http://localhost/api', {
      method: 'POST',
      body: 'payload',
      headers: { [CLIENT_IP_HEADER]: '1.2.3.4', accept: 'json' },
    });
    const real = withClientIp(spoofed, '198.51.100.7');
    expect(real.headers.get(CLIENT_IP_HEADER)).toBe('198.51.100.7');
    expect(real.headers.get('accept')).toBe('json');
    expect(await real.text()).toBe('payload');
    const unknown = withClientIp(
      new Request('http://localhost/', { headers: { [CLIENT_IP_HEADER]: '1.2.3.4' } }),
      undefined,
    );
    expect(unknown.headers.has(CLIENT_IP_HEADER)).toBe(false);
  });
});
