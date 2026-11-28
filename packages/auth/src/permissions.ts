// SPDX-License-Identifier: Apache-2.0
// What a session may do (doc/05-accounts-sync.md, scopes). REVIEW REQUIRED.
// The session's device kind decides. Web sessions manage the account and its devices; CLI, IDE and desktop sessions
// sync and may read the device list. A session without a device row gets the smaller set.
import type { DeviceKind, Scope } from '@codefree/shared';

export const PERMISSIONS = [
  'account:read',
  'account:write',
  'account:delete',
  'devices:read',
  'devices:manage',
  'sync',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const WEB: ReadonlySet<Permission> = new Set(PERMISSIONS);
const CLIENT: ReadonlySet<Permission> = new Set<Permission>(['devices:read', 'sync']);

export function permissionsFor(kind: DeviceKind | undefined): ReadonlySet<Permission> {
  return kind === 'web' ? WEB : CLIENT;
}

/** The scopes of doc/05, for display. Non-web sessions hold `devices` read-only. */
export function scopesFor(kind: DeviceKind | undefined): Scope[] {
  return kind === 'web' ? ['account', 'devices', 'sync'] : ['devices', 'sync'];
}

/** 'public' needs nothing, 'session' needs any session, a permission needs a session that holds it. */
export type AuthRouteRule = 'public' | 'session' | Permission;

/**
 * The Better Auth routes Codefree exposes under /api/auth, deny by default: anything not listed answers 404, so
 * a CLI token can't reach account-changing endpoints it has no business with.
 */
const AUTH_ROUTES: ReadonlyArray<readonly [method: string, path: RegExp, rule: AuthRouteRule]> = [
  ['POST', /^\/sign-in\/social$/, 'public'],
  ['GET', /^\/callback\/(?:google|github)$/, 'public'],
  ['GET', /^\/get-session$/, 'public'],
  ['GET', /^\/error$/, 'public'],
  ['POST', /^\/sign-out$/, 'session'],
  ['POST', /^\/device\/code$/, 'public'],
  ['POST', /^\/device\/token$/, 'public'],
  ['GET', /^\/device$/, 'devices:manage'],
  ['POST', /^\/device\/approve$/, 'devices:manage'],
  ['POST', /^\/device\/deny$/, 'devices:manage'],
  ['POST', /^\/link-social$/, 'account:write'],
  ['GET', /^\/list-accounts$/, 'account:read'],
  ['POST', /^\/unlink-account$/, 'account:write'],
];

/** The rule for a Better Auth route, given its path below /api/auth; undefined means it is not exposed. */
export function authRouteRule(method: string, path: string): AuthRouteRule | undefined {
  const m = method.toUpperCase();
  return AUTH_ROUTES.find(([routeMethod, pattern]) => routeMethod === m && pattern.test(path))?.[2];
}
