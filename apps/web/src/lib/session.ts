// SPDX-License-Identifier: Apache-2.0
// Sign-in with Google or GitHub (R8) and the account summary (doc/05-accounts-sync.md). The session is an HttpOnly
// cookie the page never sees.
import { ApiError, api } from './api.js';

export type SignInProvider = 'google' | 'github';

export interface Bootstrap {
  account: { id: string; email: string; name: string; image: string | null };
  device: { id: string; kind: string; name: string } | null;
  vault: { key_version: number; updated_at: number } | null;
  devices: { count: number; recent: Array<{ id: string; name: string; kind: string }> };
  /** The first page of changes since the `since` it was asked for. */
  changes: unknown;
}

/**
 * The account, or null when nobody is signed in. One call on load: it also brings the first page of changes since
 * `since`, which sync uses instead of pulling again (R9).
 */
export async function fetchBootstrap(since: number): Promise<Bootstrap | null> {
  try {
    return await api<Bootstrap>(`/api/v1/bootstrap?since=${since}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

/** Starts the provider's sign-in page. It comes back to this page, or to `/?error=<code>` on failure. */
export async function signIn(provider: SignInProvider): Promise<void> {
  const back = `${location.pathname}${location.search}`;
  const { url } = await api<{ url?: string }>('/api/auth/sign-in/social', {
    body: {
      provider,
      callbackURL: back.startsWith('/') && !back.startsWith('//') && back !== '/' ? back : '/dashboard',
      errorCallbackURL: '/signin',
    },
  });
  if (typeof url !== 'string' || new URL(url).protocol !== 'https:')
    throw new ApiError(0, 'bad_redirect', "Sign-in didn't return a secure address.");
  location.assign(url);
}

export async function signOut(): Promise<void> {
  await api('/api/auth/sign-out', { body: {} }).catch(() => {});
}
