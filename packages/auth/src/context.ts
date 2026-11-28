// SPDX-License-Identifier: Apache-2.0
// Who is calling, and what they may do (doc/05-accounts-sync.md, device sessions and scopes). REVIEW REQUIRED.
import type { ServerDb } from '@codefree/db';
import type { DeviceKind } from '@codefree/shared';
import type { Auth } from './config.js';
import { type DeviceRow, deviceForSession } from './devices.js';
import { type Permission, permissionsFor } from './permissions.js';

export interface Caller {
  user: { id: string; email: string; name: string; image: string | null; blocked: boolean };
  session: { id: string; expiresAt: number };
  /** Undefined for a session without a device row; it then gets the smaller permission set. */
  device: DeviceRow | undefined;
  kind: DeviceKind | undefined;
  permissions: ReadonlySet<Permission>;
}

/**
 * Resolves the session behind a request's cookie or bearer token. Undefined when there is none, or when its device
 * was revoked (even if deleting the session itself had failed).
 */
export async function authenticate(auth: Auth, db: ServerDb, headers: Headers): Promise<Caller | undefined> {
  const found = await auth.api.getSession({ headers });
  if (!found) return undefined;
  const device = await deviceForSession(db, found.session.id);
  if (device?.revokedAt) return undefined;
  const kind = device?.kind;
  return {
    user: {
      id: found.user.id,
      email: found.user.email,
      name: found.user.name,
      image: found.user.image ?? null,
      blocked: Boolean(found.user.blockedAt),
    },
    session: { id: found.session.id, expiresAt: new Date(found.session.expiresAt).getTime() },
    device,
    kind,
    permissions: permissionsFor(kind),
  };
}
