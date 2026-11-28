// SPDX-License-Identifier: Apache-2.0
// Better Auth configuration (doc/05-accounts-sync.md). REVIEW REQUIRED. Moves to packages/auth in P1-02.
// Must list the same plugins and user fields as packages/db/scripts/auth-schema.config.ts.
import { type ServerDb, serverSchema } from '@codefree/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { bearer } from 'better-auth/plugins';
import { deviceAuthorization } from 'better-auth/plugins/device-authorization';

/** Client id the CLI sends with the RFC 8628 device grant. */
export const CLI_CLIENT_ID = 'codefree-cli';

export interface OAuthApp {
  clientId: string;
  clientSecret: string;
}

export interface AuthConfig {
  db: ServerDb;
  secret: string;
  /** Public origin, e.g. https://codefree.<subdomain>.workers.dev */
  baseURL: string;
  google?: OAuthApp | undefined;
  github?: OAuthApp | undefined;
}

export function createAuth(config: AuthConfig) {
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
    session: { expiresIn: 60 * 60 * 24 * 60, updateAge: 60 * 60 * 24 },
    user: {
      additionalFields: {
        blockedAt: { type: 'date', required: false, input: false },
        shard: { type: 'number', required: false, defaultValue: 0, input: false },
      },
    },
    // Link only on a provider-verified email; never force-link (doc/05, linking).
    account: { accountLinking: { enabled: true, trustedProviders: [] } },
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for'] } },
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
