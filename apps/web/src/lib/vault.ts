// SPDX-License-Identifier: Apache-2.0
// Vault setup and unlock in the browser (doc/06-crypto.md, setup and unlock). Keys are made and unwrapped here;
// the server only ever receives the wraps.
import {
  CryptoError,
  changePassphrase,
  createVault,
  MIN_PASSPHRASE_LENGTH,
  newRecoveryKey,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type VaultRecord,
} from '@codefree/crypto';
import { ApiError, api } from './api.js';
import { saveVaultKey } from './store.js';

export { MIN_PASSPHRASE_LENGTH };

export async function fetchVaultRecord(): Promise<VaultRecord | null> {
  try {
    return await api<VaultRecord>('/api/v1/vault');
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** A vault made in memory, waiting for the user to save the recovery key. */
export interface PendingVault {
  recoveryKey: string;
  /** The last group, which the user may type back instead of downloading. */
  lastGroup: string;
  /** Uploads the wraps and keeps the key. Call only after the recovery key is saved. */
  finish(): Promise<CryptoKey>;
}

export async function prepareVault(userId: string, passphrase: string): Promise<PendingVault> {
  const vault = await createVault(userId, passphrase);
  const raw = vault.vaultKey;
  let done = false;
  return {
    recoveryKey: vault.recoveryKey,
    lastGroup: vault.recoveryKey.split('-').at(-1) ?? '',
    async finish() {
      if (done) throw new Error('already finished');
      await api('/api/v1/vault', { method: 'PUT', body: { ...vault.record, previous_key_version: null } });
      done = true;
      return saveVaultKey(raw, userId, vault.record.key_version);
    },
  };
}

export class WrongSecretError extends Error {
  override readonly name = 'WrongSecretError';
}

export async function unlockVault(
  record: VaultRecord,
  userId: string,
  secret: string,
  using: 'passphrase' | 'recovery',
): Promise<CryptoKey> {
  let raw: Uint8Array;
  try {
    raw =
      using === 'recovery'
        ? await unlockWithRecoveryKey(record, userId, secret)
        : await unlockWithPassphrase(record, userId, secret);
  } catch (error) {
    if (error instanceof CryptoError)
      throw new WrongSecretError(using === 'recovery' ? 'That recovery key is wrong.' : 'Wrong passphrase.');
    throw error;
  }
  return saveVaultKey(raw, userId, record.key_version);
}

/** Unwraps with the current passphrase, runs `change` on the raw key, uploads the new wraps, wipes the key. */
async function rewrap(
  userId: string,
  passphrase: string,
  change: (record: VaultRecord, raw: Uint8Array) => Promise<VaultRecord>,
): Promise<void> {
  const record = await fetchVaultRecord();
  if (!record) throw new Error('This account has no vault.');
  let raw: Uint8Array;
  try {
    raw = await unlockWithPassphrase(record, userId, passphrase);
  } catch (error) {
    if (error instanceof CryptoError) throw new WrongSecretError('Your current passphrase is wrong.');
    throw error;
  }
  try {
    const next = await change(record, raw);
    await api('/api/v1/vault', {
      method: 'PUT',
      body: { ...next, previous_key_version: record.key_version },
    });
  } finally {
    raw.fill(0);
  }
}

/** A new passphrase. Items and the recovery key stay as they are. */
export function changeVaultPassphrase(userId: string, current: string, next: string): Promise<void> {
  return rewrap(userId, current, (record, raw) => changePassphrase(record, userId, raw, next));
}

/** A new recovery key; the old one stops working. Returns the new key, to show once. */
export async function replaceRecoveryKey(userId: string, passphrase: string): Promise<string> {
  let recoveryKey = '';
  await rewrap(userId, passphrase, async (record, raw) => {
    const made = await newRecoveryKey(record, userId, raw);
    recoveryKey = made.recoveryKey;
    return made.record;
  });
  return recoveryKey;
}
