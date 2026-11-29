// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  CryptoError,
  changePassphrase,
  createVault,
  DEFAULT_KDF,
  decodeRecoveryKey,
  decryptItem,
  deriveKey,
  encryptItem,
  importVaultKey,
  MAX_ITEM_CIPHERTEXT_BYTES,
  newRecoveryKey,
  toBase64Url,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
} from '../src/index.js';

// Argon2 compiles WebAssembly at runtime, which workerd forbids. The server never derives keys (doc/03).
const isWorkerd = globalThis.navigator?.userAgent === 'Cloudflare-Workers';
const PASS = 'correct horse battery staple';
const ctx = { userId: 'user-1', itemId: 'item-1', keyVersion: 1 };
const errorCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'none';
  } catch (e) {
    return e instanceof CryptoError ? e.code : `unexpected: ${String(e)}`;
  }
};

describe.skipIf(isWorkerd)('vault lifecycle', () => {
  it('creates a vault that unlocks with the passphrase and with the recovery key', async () => {
    const v = await createVault('user-1', PASS);
    expect(v.record.key_version).toBe(1);
    expect(v.record.kdf).toMatchObject(DEFAULT_KDF);
    expect(v.recoveryKey).toMatch(/^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
    expect(toBase64Url(await unlockWithPassphrase(v.record, 'user-1', PASS))).toBe(toBase64Url(v.vaultKey));
    expect(toBase64Url(await unlockWithRecoveryKey(v.record, 'user-1', v.recoveryKey.toLowerCase()))).toBe(
      toBase64Url(v.vaultKey),
    );
  }, 60_000);

  it('rejects a wrong passphrase, a wrong user, and a weak passphrase', async () => {
    const v = await createVault('user-1', PASS);
    expect(await errorCode(unlockWithPassphrase(v.record, 'user-1', `${PASS}!`))).toBe('wrong_secret');
    expect(await errorCode(unlockWithPassphrase(v.record, 'user-2', PASS))).toBe('wrong_secret');
    expect(await errorCode(createVault('user-1', 'short pass'))).toBe('weak_passphrase');
  }, 60_000);

  it('changes the passphrase without touching items or the recovery wrap', async () => {
    const v = await createVault('user-1', PASS);
    const key = await importVaultKey(v.vaultKey);
    const sealed = await encryptItem(key, ctx, { kind: 'credential', schema_version: 1, data: { s: 'x' } });
    const next = await changePassphrase(v.record, 'user-1', v.vaultKey, 'a brand new passphrase');
    expect(next.wrap_recovery).toBe(v.record.wrap_recovery);
    expect(next.kdf.salt).not.toBe(v.record.kdf.salt);
    expect(await errorCode(unlockWithPassphrase(next, 'user-1', PASS))).toBe('wrong_secret');
    const raw = await unlockWithPassphrase(next, 'user-1', 'a brand new passphrase');
    expect((await decryptItem(await importVaultKey(raw), ctx, sealed)).data).toEqual({ s: 'x' });
  }, 60_000);

  it('makes a new recovery key that unlocks, while the old one stops working', async () => {
    const v = await createVault('user-1', PASS);
    const next = await newRecoveryKey(v.record, 'user-1', v.vaultKey);
    expect(next.record.wrap_passphrase).toBe(v.record.wrap_passphrase);
    expect(next.recoveryKey).not.toBe(v.recoveryKey);
    expect(await unlockWithRecoveryKey(next.record, 'user-1', next.recoveryKey)).toEqual(v.vaultKey);
    expect(await errorCode(unlockWithRecoveryKey(next.record, 'user-1', v.recoveryKey))).toBe('wrong_secret');
  }, 60_000);

  it('refuses KDF parameters that downgrade or exhaust the device', async () => {
    const salt = 'AAECAwQFBgcICQoLDA0ODw';
    const weak = { alg: 'argon2id', m: 1024, t: 1, p: 1, salt } as const;
    const huge = { alg: 'argon2id', m: 8_388_608, t: 3, p: 1, salt } as const;
    expect(await errorCode(deriveKey(PASS, weak))).toBe('bad_kdf');
    expect(await errorCode(deriveKey(PASS, huge))).toBe('bad_kdf');
    expect(await errorCode(deriveKey(PASS, { ...DEFAULT_KDF, salt: 'AAEC' }))).toBe('bad_kdf');
  });
});

describe('items', () => {
  const rawKey = new Uint8Array(32).fill(7);

  it('round-trips and uses a fresh nonce every time', async () => {
    const key = await importVaultKey(rawKey);
    const plain = { kind: 'profile', schema_version: 2, data: { models: ['a', 'b'] } };
    const a = await encryptItem(key, ctx, plain);
    const b = await encryptItem(key, ctx, plain);
    expect(toBase64Url(a)).not.toBe(toBase64Url(b));
    expect(await decryptItem(key, ctx, a)).toEqual(plain);
  });

  it('binds ciphertext to user, item and key version', async () => {
    const key = await importVaultKey(rawKey);
    const sealed = await encryptItem(key, ctx, { kind: 'alias', schema_version: 1, data: 1 });
    for (const other of [
      { ...ctx, userId: 'user-2' },
      { ...ctx, itemId: 'item-2' },
      { ...ctx, keyVersion: 2 },
    ]) {
      expect(await errorCode(decryptItem(key, other, sealed))).toBe('wrong_secret');
    }
  });

  it('detects tampering and unknown formats', async () => {
    const key = await importVaultKey(rawKey);
    const sealed = await encryptItem(key, ctx, { kind: 'alias', schema_version: 1, data: 'x' });
    const flipped = sealed.slice();
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
    expect(await errorCode(decryptItem(key, ctx, flipped))).toBe('wrong_secret');
    const v2 = sealed.slice();
    v2[0] = 2;
    expect(await errorCode(decryptItem(key, ctx, v2))).toBe('bad_format');
  });

  it('enforces the 16 KB item limit', async () => {
    const key = await importVaultKey(rawKey);
    const big = { kind: 'mcp_server', schema_version: 1, data: 'x'.repeat(MAX_ITEM_CIPHERTEXT_BYTES) };
    expect(await errorCode(encryptItem(key, ctx, big))).toBe('too_large');
  });

  it('keeps the browser vault key non-extractable by default', async () => {
    const key = await importVaultKey(rawKey);
    expect(key.extractable).toBe(false);
  });
});

describe('recovery key encoding', () => {
  it('rejects bad input with a format error', () => {
    expect(() => decodeRecoveryKey('AAAA')).toThrow(CryptoError);
    expect(() => decodeRecoveryKey('1'.repeat(52))).toThrow(CryptoError);
  });
});
