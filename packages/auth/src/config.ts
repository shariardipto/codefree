// SPDX-License-Identifier: Apache-2.0
// Better Auth configuration (doc/05-accounts-sync.md). REVIEW REQUIRED.
// packages/db/scripts/auth-schema.config.ts must list the same plugins and user fields.
import { bumpCounter, type ServerDb, serverSchema } from '@codefree/db';
import { DEFAULT_QUOTAS, type DeviceKind } from '@codefree/shared';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { bearer } from 'better-auth/plugins';
import { deviceAuthorization } from 'better-auth/plugins/device-authorization';
import { activeDeviceCount, createDeviceRow, DEVICE_NAME_HEADER, describeDevice } from './devices.js';

/** Client id the CLI sends with the RFC 8628 device grant. */
export const CLI_CLIENT_ID = 'codefree-cli';

const DAY_SECONDS = 24 * 60 * 60;
const DAY_MS = DAY_SECONDS * 1000;

export interface OAuthApp {
  clientId: string;
  clientSecret: string;
}

export interface AuthConfig {
  db: ServerDb;
  secret: string;
  /** The public origin, e.g. https://codefree.shariardipto.workers.dev */
  baseURL: string;
  google?: OAuthApp | undefined;
  github?: OAuthApp | undefined;
  /** The one header that carries the client IP (client-ip.ts). */
  clientIpHeader: string;
  /** Device cap per account (doc/05, quotas). */
  maxDevices?: number;
  /** New accounts per client IP per UTC day (doc/05, quotas). */
  maxSignupsPerIpPerDay?: number;
  now?: () => number;
}

/** The kind of device a session is for, from the endpoint that creates it. Undefined: Codefree code does it. */
function kindFromEndpoint(path: string | undefined): DeviceKind | undefined {
  if (!path) return undefined;
  if (path === '/device/token') return 'cli';
  if (path.startsWith('/callback/') || path === '/sign-in/social') return 'web';
  return undefined;
}

/** Counter key for sign-ups from one IP: an HMAC, so raw addresses are never stored. */
async function signupKey(secret: string, ip: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`signup-ip:${ip}`)),
  );
  return `signup:${Array.from(mac.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export const tooManyDevices = (max: number) =>
  `This account already has ${max} devices. Revoke one on the web, then try again.`;

interface HookContext {
  path?: string;
  headers?: Headers;
  request?: Request;
}

export function createAuth(config: AuthConfig) {
  const now = config.now ?? Date.now;
  const maxDevices = config.maxDevices ?? DEFAULT_QUOTAS.devicesPerUser;
  const maxSignups = config.maxSignupsPerIpPerDay ?? DEFAULT_QUOTAS.newAccountsPerIpPerDay;

  return betterAuth({
    database: drizzleAdapter(config.db, {
      provider: 'sqlite',
      schema: {
        user: serverSchema.user,
        session: serverSchema.session,
        account: serverSchema.account,
        verification: serverSchema.verification,
        deviceCode: serverSchema.deviceCode,
      },
    }),
    secret: config.secret,
    baseURL: config.baseURL,
    basePath: '/api/auth',
    telemetry: { enabled: false },
    emailAndPassword: { enabled: false },
    socialProviders: {
      ...(config.google ? { google: { ...config.google, scope: ['openid', 'email', 'profile'] } } : {}),
      ...(config.github ? { github: { ...config.github, scope: ['read:user', 'user:email'] } } : {}),
    },
    // 60 days without use, renewed at most once a day (doc/05, device sessions).
    session: { expiresIn: 60 * DAY_SECONDS, updateAge: DAY_SECONDS },
    user: {
      additionalFields: {
        blockedAt: { type: 'date', required: false, input: false },
        shard: { type: 'number', required: false, defaultValue: 0, input: false },
      },
    },
    account: {
      // Provider tokens are only needed during sign-in; at rest they are encrypted with the secret.
      encryptOAuthTokens: true,
      // Link only on a provider-verified email; never force-link (doc/05, linking).
      accountLinking: { enabled: true, trustedProviders: [] },
    },
    advanced: { ipAddress: { ipAddressHeaders: [config.clientIpHeader] } },
    databaseHooks: {
      user: {
        create: {
          before: async (_user, ctx) => {
            const context = ctx as HookContext | null;
            const ip = (context?.headers ?? context?.request?.headers)?.get(config.clientIpHeader)?.trim();
            if (!ip) return;
            const count = await bumpCounter(config.db, await signupKey(config.secret, ip), DAY_MS, now());
            if (count > maxSignups) {
              throw new APIError('TOO_MANY_REQUESTS', {
                message: 'Too many new accounts from this network today. Try again tomorrow.',
                code: 'daily_quota',
              });
            }
          },
        },
      },
      session: {
        create: {
          // Browsers always get in (the web is where devices are managed); other devices respect the cap.
          before: async (session, ctx) => {
            if (kindFromEndpoint((ctx as HookContext | null)?.path) !== 'cli') return;
            if ((await activeDeviceCount(config.db, session.userId)) >= maxDevices) {
              throw new APIError('FORBIDDEN', {
                message: tooManyDevices(maxDevices),
                code: 'quota_exceeded',
              });
            }
          },
          after: async (session, ctx) => {
            const context = ctx as HookContext | null;
            const kind = kindFromEndpoint(context?.path);
            if (!kind) return;
            const headers = context?.headers ?? context?.request?.headers;
            const { name, platform } = describeDevice({
              kind,
              userAgent: session.userAgent,
              name: headers?.get(DEVICE_NAME_HEADER),
            });
            await createDeviceRow(config.db, {
              userId: session.userId,
              sessionId: session.id,
              kind,
              name,
              platform,
              now: now(),
            });
          },
        },
      },
    },
    plugins: [
      bearer(),
      deviceAuthorization({
        expiresIn: '30m',
        interval: '5s',
        validateClient: (clientId: string) => clientId === CLI_CLIENT_ID,
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
