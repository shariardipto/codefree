// SPDX-License-Identifier: Apache-2.0
// Device rows (doc/05-accounts-sync.md, device sessions): one per signed-in browser, CLI, IDE or desktop app, tied
// to its session. REVIEW REQUIRED.
import { type ServerDb, serverSchema as s } from '@codefree/db';
import type { DeviceKind } from '@codefree/shared';
import { and, count, desc, eq, isNotNull, isNull, lt } from 'drizzle-orm';

/** `last_seen_at` is written at most this often. */
/** A device's last-seen time is written at most once a day (ADR-044: writes are the scarce D1 limit). */
export const LAST_SEEN_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** A client may name itself with this header when it signs in. */
export const DEVICE_NAME_HEADER = 'x-codefree-device-name';
const NAME_MAX = 64;

const APP_NAMES: Readonly<Record<DeviceKind, string>> = {
  web: 'Browser',
  cli: 'Codefree CLI',
  vscode: 'VS Code',
  desktop: 'Codefree Desktop',
};

/** Node's process.platform values, as sent in Codefree clients' user agents. */
const NODE_PLATFORMS: Readonly<Record<string, string>> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

function platformOf(userAgent: string): string | null {
  const node = /^codefree-[\w-]+\/[\w.+-]+ \((win32|darwin|linux)\b/.exec(userAgent);
  if (node?.[1]) return NODE_PLATFORMS[node[1]] ?? null;
  if (/Windows/.test(userAgent)) return 'Windows';
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'iOS';
  if (/Mac OS X|Macintosh/.test(userAgent)) return 'macOS';
  if (/Android/.test(userAgent)) return 'Android';
  if (/CrOS/.test(userAgent)) return 'ChromeOS';
  if (/Linux|X11/.test(userAgent)) return 'Linux';
  return null;
}

function browserOf(userAgent: string): string | undefined {
  if (/\bEdg\//.test(userAgent)) return 'Edge';
  if (/\bOPR\//.test(userAgent)) return 'Opera';
  if (/\bFirefox\//.test(userAgent)) return 'Firefox';
  if (/\bChrome\//.test(userAgent)) return 'Chrome';
  if (/\bSafari\//.test(userAgent)) return 'Safari';
  return undefined;
}

const cleanName = (name: string | null | undefined): string =>
  (name ?? '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);

/** A readable name for a device: "Chrome on macOS", "Codefree CLI on Windows". A name the client chose wins. */
export function describeDevice(input: {
  kind: DeviceKind;
  userAgent?: string | null | undefined;
  name?: string | null | undefined;
}): { name: string; platform: string | null } {
  const userAgent = input.userAgent ?? '';
  const platform = userAgent ? platformOf(userAgent) : null;
  const chosen = cleanName(input.name);
  if (chosen) return { name: chosen, platform };
  const app = (input.kind === 'web' && browserOf(userAgent)) || APP_NAMES[input.kind];
  return { name: platform ? `${app} on ${platform}` : app, platform };
}

export interface DeviceRow {
  id: string;
  userId: string;
  sessionId: string | null;
  kind: DeviceKind;
  name: string;
  platform: string | null;
  createdAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
}

/** Devices that count against the cap: not revoked, and with a session that still exists. */
const active = (userId: string) =>
  and(eq(s.device.userId, userId), isNull(s.device.revokedAt), isNotNull(s.device.sessionId));

export async function activeDeviceCount(db: ServerDb, userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(s.device).where(active(userId));
  return row?.n ?? 0;
}

export async function createDeviceRow(
  db: ServerDb,
  input: {
    userId: string;
    sessionId: string;
    kind: DeviceKind;
    name: string;
    platform: string | null;
    now: number;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(s.device).values({
    id,
    userId: input.userId,
    sessionId: input.sessionId,
    kind: input.kind,
    name: input.name,
    platform: input.platform,
    createdAt: input.now,
    lastSeenAt: input.now,
  });
  return id;
}

export async function deviceForSession(db: ServerDb, sessionId: string): Promise<DeviceRow | undefined> {
  const [row] = await db.select().from(s.device).where(eq(s.device.sessionId, sessionId)).limit(1);
  return row as DeviceRow | undefined;
}

/** Records activity, at most once per LAST_SEEN_INTERVAL_MS (one conditional UPDATE, usually a no-op). */
export async function touchDevice(db: ServerDb, deviceId: string, now: number): Promise<void> {
  await db
    .update(s.device)
    .set({ lastSeenAt: now })
    .where(and(eq(s.device.id, deviceId), lt(s.device.lastSeenAt, now - LAST_SEEN_INTERVAL_MS)));
}

export async function listDevices(db: ServerDb, userId: string): Promise<DeviceRow[]> {
  const rows = await db
    .select()
    .from(s.device)
    .where(active(userId))
    .orderBy(desc(s.device.lastSeenAt))
    .limit(50);
  return rows as DeviceRow[];
}

/** Renames one of the user's devices. False when the user has no such device. */
export async function renameDevice(
  db: ServerDb,
  userId: string,
  deviceId: string,
  name: string,
): Promise<boolean> {
  const clean = cleanName(name);
  if (!clean) return false;
  const updated = await db
    .update(s.device)
    .set({ name: clean })
    .where(and(eq(s.device.id, deviceId), eq(s.device.userId, userId), isNull(s.device.revokedAt)))
    .returning({ id: s.device.id });
  return updated.length > 0;
}

/**
 * Revokes one of the user's devices and ends its session. The device is marked first, so the session is refused
 * at once even if deleting it fails. False when the user has no such active device.
 */
export async function revokeDevice(
  db: ServerDb,
  userId: string,
  deviceId: string,
  now: number,
): Promise<boolean> {
  const [revoked] = await db
    .update(s.device)
    .set({ revokedAt: now })
    .where(and(eq(s.device.id, deviceId), eq(s.device.userId, userId), isNull(s.device.revokedAt)))
    .returning({ sessionId: s.device.sessionId });
  if (!revoked) return false;
  if (revoked.sessionId) await db.delete(s.session).where(eq(s.session.id, revoked.sessionId));
  return true;
}
