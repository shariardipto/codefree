// SPDX-License-Identifier: Apache-2.0
// The key that encrypts this install's items (doc/06-crypto.md):
//  - signed in: the vault key after `unlock`, kept in the keychain until `lock` or `logout`;
//  - no account (local mode, doc/05): the local master key, 32 random bytes made on first use and kept in the
//    keychain. Items use the same format, bound to the user id `local`.
import { fromBase64Url, importVaultKey, toBase64Url } from '@codefree/crypto';
import { unlockRequired } from './errors.js';
import { getMeta } from './local.js';
import type { Services } from './services.js';

export interface ItemKeys {
  key: CryptoKey;
  /** Bound into every item's AAD (doc/06, formats). */
  userId: string;
  keyVersion: number;
  source: 'vault' | 'local';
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

/** The vault key if it is unlocked, without looking at the session. */
export async function loadVaultKeys(services: Services): Promise<ItemKeys | undefined> {
  const raw = await services.secrets.get('vault-key');
  if (!raw) return undefined;
  const db = await services.db();
  const userId = await getMeta<string>(db, 'user_id');
  const keyVersion = await getMeta<number>(db, 'vault_key_version');
  if (!userId || !keyVersion) return undefined;
  return { key: await importVaultKey(fromBase64Url(raw)), userId, keyVersion, source: 'vault' };
}

/** Signed in: the vault key, or nothing while it is locked. No account: the local master key. */
export async function loadItemKeys(services: Services): Promise<ItemKeys | undefined> {
  if (!(await services.secrets.get('session'))) return loadLocalKeys(services);
  return loadVaultKeys(services);
}

export async function requireItemKeys(services: Services): Promise<ItemKeys> {
  const keys = await loadItemKeys(services);
  if (!keys) throw unlockRequired();
  return keys;
}
