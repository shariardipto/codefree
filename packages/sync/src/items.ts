// SPDX-License-Identifier: Apache-2.0
// What synced items hold (doc/05-accounts-sync.md, items), shared by every client so they read each other's
// changes. Each item is `{kind, schema_version, data}`, encrypted as doc/06-crypto.md says, before it is a record.
import { decryptItem, encryptItem, fromBase64Url, toBase64Url } from '@codefree/crypto';

export const ITEM_SCHEMA_VERSION = 1;

export interface ModelEntry {
  id: string;
  context_window: number;
  tools?: boolean;
  vision?: boolean;
  /** An embedding model (it serves /v1/embeddings only), and its vector size when known. */
  embedding?: boolean;
  dimensions?: number;
  /** Facts the catalog didn't know, so they were assumed. */
  assumed?: boolean;
}

export interface ConnectionData {
  /** A provider id from the registry, or `custom`. */
  provider: string;
  label: string;
  /** Overrides the registry URL; required for custom endpoints. */
  base_url?: string;
  models: ModelEntry[];
  /** A server on this machine or network: the URL guard allows private addresses for it. */
  local?: boolean;
}
export interface CredentialData {
  connection_id: string;
  secret: string;
  hint: string;
}
export interface ProfileData {
  name: string;
  mode: 'pinned' | 'auto';
  strategy?: unknown;
  filters?: Record<string, unknown>;
  models: Array<{ model: string; connection_id?: string | null }>;
}
export interface AliasData {
  name: string;
  target_kind: 'profile' | 'model';
  target: string;
}

/**
 * One of the user's MCP servers (ADR-027), started by the gateway on a device only once approved there. No machine
 * paths: `{home}` and `{env:NAME}` stand for this machine's home folder and environment, filled in at start.
 */
export interface McpServerData {
  /** The tool prefix: `<name>.<tool>`. */
  name: string;
  /** A command on PATH (`npx`, `uvx`, `docker`…). */
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface ItemDataByKind {
  connection: ConnectionData;
  credential: CredentialData;
  profile: ProfileData;
  alias: AliasData;
  mcp_server: McpServerData;
}
export type ItemKind = keyof ItemDataByKind;
export const ITEM_KINDS: readonly ItemKind[] = ['connection', 'credential', 'profile', 'alias', 'mcp_server'];

/** The key and the context bound into each item's AAD. */
export interface ItemKeys {
  key: CryptoKey;
  userId: string;
  keyVersion: number;
}

const context = (keys: ItemKeys, itemId: string) => ({
  userId: keys.userId,
  itemId,
  keyVersion: keys.keyVersion,
});

/** The base64url ciphertext of one item, as a record carries it. */
export async function encryptItemData<K extends ItemKind>(
  keys: ItemKeys,
  itemId: string,
  kind: K,
  data: ItemDataByKind[K],
): Promise<string> {
  return toBase64Url(
    await encryptItem(keys.key, context(keys, itemId), { kind, schema_version: ITEM_SCHEMA_VERSION, data }),
  );
}

export async function decryptItemData(keys: ItemKeys, itemId: string, ciphertext: string) {
  return decryptItem(keys.key, context(keys, itemId), fromBase64Url(ciphertext));
}

/** `…abcd`: enough to recognise a key, never enough to use it. */
export const keyHint = (secret: string) => `…${secret.slice(-4)}`;
