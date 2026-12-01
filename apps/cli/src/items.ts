// SPDX-License-Identifier: Apache-2.0
// Keys at rest on this machine: a credential row keeps its key sealed under the local master key (vault.ts), in the
// same format items used (doc/06-crypto.md), so a secret is only ever decrypted in memory, for one call. Since Phase
// 5 the rows come from the settings document (settings-sync.ts).
import { type CredentialData, decryptItemData } from '@codefree/sync';
import type { ItemKeys } from './vault.js';

export {
  type ConnectionData,
  type CredentialData,
  keyHint,
  type McpServerData,
  type ModelEntry,
} from '@codefree/sync';

/** Decrypts one credential's secret, in memory, for one call. */
export async function credentialSecret(
  keys: ItemKeys,
  credentialId: string,
  secretEnc: string,
): Promise<string> {
  const item = await decryptItemData(keys, credentialId, secretEnc);
  return (item.data as CredentialData).secret;
}
