// SPDX-License-Identifier: Apache-2.0
// Provider keys at rest on the server (P5-03; ADR-041): what's stored is ciphertext, it opens only for the same user
// and reference, a new master key takes over without breaking old values, and nothing leaks a key.
import { describe, expect, it } from 'vitest';
import { CryptoError, newKeyEntry, openSecret, parseKeyring, sealSecret, secretHint } from '../src/index.js';

const KEY = 'gsk_live_0123456789abcdefghijklmnopqrstuv';
const ADA = { userId: 'u-ada', ref: 'c-groq' };

const code = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    return error instanceof CryptoError ? error.code : 'other';
  }
  return undefined;
};

describe('server keyring', () => {
  it('stores ciphertext only, and opens it again for the same user and reference', async () => {
    const keyring = await parseKeyring(newKeyEntry('k1'));
    const sealed = await sealSecret(keyring, KEY, ADA);
    expect(sealed).toMatch(/^k1\.[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain(KEY);
    expect(sealed).not.toContain(KEY.slice(4, 20));
    expect(await openSecret(keyring, sealed, ADA)).toBe(KEY);
    // A fresh nonce every time: the same key never seals the same way twice.
    expect(await sealSecret(keyring, KEY, ADA)).not.toBe(sealed);
    expect(secretHint(KEY)).toBe('stuv');
  });

  it('refuses a value copied to another user or reference, changed, or sealed with an unknown key', async () => {
    const keyring = await parseKeyring(newKeyEntry('k1'));
    const sealed = await sealSecret(keyring, KEY, ADA);
    expect(await code(openSecret(keyring, sealed, { ...ADA, userId: 'u-eve' }))).toBe('wrong_secret');
    expect(await code(openSecret(keyring, sealed, { ...ADA, ref: 'c-other' }))).toBe('wrong_secret');
    const flipped = sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BA' : 'AA');
    expect(await code(openSecret(keyring, flipped, ADA))).toBe('wrong_secret');
    expect(await code(openSecret(keyring, `k9${sealed.slice(2)}`, ADA))).toBe('wrong_secret');
    const other = await parseKeyring(newKeyEntry('k1'));
    expect(await code(openSecret(other, sealed, ADA))).toBe('wrong_secret');
  });

  it('lets a new master key take over: old values still open, new ones use the new key', async () => {
    const k1 = newKeyEntry('k1');
    const before = await parseKeyring(k1);
    const old = await sealSecret(before, KEY, ADA);
    const rotated = await parseKeyring(`${newKeyEntry('k2')},${k1}`);
    expect(rotated.current).toBe('k2');
    expect(await openSecret(rotated, old, ADA)).toBe(KEY);
    expect(await sealSecret(rotated, KEY, ADA)).toMatch(/^k2\./);
  });

  it('refuses a missing or malformed secret, without echoing it', async () => {
    const entry = newKeyEntry('k1');
    for (const secret of [
      undefined,
      '',
      'k1',
      `K1:${entry.slice(3)}`,
      'k1:short',
      `${entry},${entry}`,
      `${entry}:x`,
    ]) {
      const failure = await parseKeyring(secret).then(
        () => undefined,
        (error: Error) => error,
      );
      expect(failure, String(secret)).toBeInstanceOf(CryptoError);
      expect(failure?.message).not.toContain(entry.slice(3));
    }
    const keyring = await parseKeyring(entry);
    expect(await code(sealSecret(keyring, '', ADA))).toBe('bad_format');
    expect(await code(sealSecret(keyring, 'x'.repeat(5000), ADA))).toBe('too_large');
  });
});
