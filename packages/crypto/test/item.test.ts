// SPDX-License-Identifier: Apache-2.0
// Values sealed at rest (doc/06-crypto.md): bound to user, id and key version; tampering and size are caught.
import { describe, expect, it } from 'vitest';
import {
  CryptoError,
  decryptItem,
  encryptItem,
  importItemKey,
  MAX_ITEM_CIPHERTEXT_BYTES,
  toBase64Url,
} from '../src/index.js';

const ctx = { userId: 'user-1', itemId: 'item-1', keyVersion: 1 };
const errorCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'none';
  } catch (e) {
    return e instanceof CryptoError ? e.code : `unexpected: ${String(e)}`;
  }
};

describe('items', () => {
  const rawKey = new Uint8Array(32).fill(7);

  it('round-trips and uses a fresh nonce every time', async () => {
    const key = await importItemKey(rawKey);
    const plain = { kind: 'credential', schema_version: 1, data: { secret: 'sk-1' } };
    const a = await encryptItem(key, ctx, plain);
    const b = await encryptItem(key, ctx, plain);
    expect(toBase64Url(a)).not.toBe(toBase64Url(b));
    expect(await decryptItem(key, ctx, a)).toEqual(plain);
  });

  it('binds ciphertext to user, item and key version', async () => {
    const key = await importItemKey(rawKey);
    const sealed = await encryptItem(key, ctx, { kind: 'connection', schema_version: 1, data: 1 });
    for (const other of [
      { ...ctx, userId: 'user-2' },
      { ...ctx, itemId: 'item-2' },
      { ...ctx, keyVersion: 2 },
    ]) {
      expect(await errorCode(decryptItem(key, other, sealed))).toBe('wrong_secret');
    }
  });

  it('detects tampering and unknown formats', async () => {
    const key = await importItemKey(rawKey);
    const sealed = await encryptItem(key, ctx, { kind: 'connection', schema_version: 1, data: 'x' });
    const flipped = sealed.slice();
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
    expect(await errorCode(decryptItem(key, ctx, flipped))).toBe('wrong_secret');
    const v2 = sealed.slice();
    v2[0] = 2;
    expect(await errorCode(decryptItem(key, ctx, v2))).toBe('bad_format');
  });

  it('enforces the 16 KB item limit', async () => {
    const key = await importItemKey(rawKey);
    const big = { kind: 'mcp_server', schema_version: 1, data: 'x'.repeat(MAX_ITEM_CIPHERTEXT_BYTES) };
    expect(await errorCode(encryptItem(key, ctx, big))).toBe('too_large');
  });

  it('keeps the key non-extractable by default', async () => {
    const key = await importItemKey(rawKey);
    expect(key.extractable).toBe(false);
  });
});
