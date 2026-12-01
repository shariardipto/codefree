// SPDX-License-Identifier: Apache-2.0
// The key that encrypts this machine's copy of provider keys and credentials (doc/06-crypto.md): the local master key,
// 32 random bytes made on first use and kept in the keychain. Since Phase 5 there is no vault or passphrase (ADR-041):
// signed in or not, keys at rest here are sealed under this key, bound to the user id `local`.
import { fromBase64Url, importVaultKey, toBase64Url } from '@codefree/crypto';
import type { Services } from './services.js';

export interface ItemKeys {
  key: CryptoKey;
  /** Bound into every sealed value's AAD (doc/06, formats). */
  userId: string;
  keyVersion: number;
  source: 'local';
}

export const LOCAL_USER = 'local';

/** The local master key, made on first use. */
export async function loadLocalKeys(services: Services): Promise<ItemKeys> {
  let raw = await services.secrets.get('local-master-key');
  if (!raw) {
    raw = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    await services.secrets.set('local-master-key', raw);
  }
  return {
    key: await importVaultKey(fromBase64Url(raw)),
    userId: LOCAL_USER,
    keyVersion: 1,
    source: 'local',
  };
}

/** The key the gateway opens credentials with: always the local master key now. */
export const loadItemKeys = loadLocalKeys;
export const requireItemKeys = loadLocalKeys;
