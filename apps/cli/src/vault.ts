// SPDX-License-Identifier: Apache-2.0
// The key that encrypts this install's items (doc/06-crypto.md): the vault key after `unlock`, kept in the
// keychain until `lock` or `logout`. Local mode (no account) adds the local master key.
import { fromBase64Url, importVaultKey } from '@codefree/crypto';
import { unlockRequired } from './errors.js';
import { getMeta } from './local.js';
import type { Services } from './services.js';

export interface ItemKeys {
  key: CryptoKey;
  /** Bound into every item's AAD (doc/06, formats). */
  userId: string;
  keyVersion: number;
}

export async function loadItemKeys(services: Services): Promise<ItemKeys | undefined> {
  const raw = await services.secrets.get('vault-key');
  if (!raw) return undefined;
  const db = await services.db();
  const userId = await getMeta<string>(db, 'user_id');
  const keyVersion = await getMeta<number>(db, 'vault_key_version');
  if (!userId || !keyVersion) return undefined;
  return { key: await importVaultKey(fromBase64Url(raw)), userId, keyVersion };
}

export async function requireItemKeys(services: Services): Promise<ItemKeys> {
  const keys = await loadItemKeys(services);
  if (!keys) throw unlockRequired();
  return keys;
}
