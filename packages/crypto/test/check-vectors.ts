// SPDX-License-Identifier: Apache-2.0
// Runtime-neutral vector check shared by Vitest (Node, workerd, Chromium) and the Bun script.
import { importAesKey, open, seal } from '../src/aead.js';
import { fromBase64Url, fromUtf8, toBase64Url, utf8 } from '../src/encoding.js';
import vectors from './vectors.json' with { type: 'json' };

export async function checkVectors(): Promise<string[]> {
  const failures: string[] = [];
  const expectEq = (name: string, actual: string, expected: string) => {
    if (actual !== expected) failures.push(`${name}: expected ${expected}, got ${actual}`);
  };

  for (const v of vectors.aead) {
    const key = await importAesKey(fromBase64Url(v.key));
    const plaintext = utf8(v.plaintext);
    const sealed = await seal(key, fromBase64Url(v.nonce), plaintext, utf8(v.aad));
    expectEq(`seal(${v.name})`, toBase64Url(sealed), v.sealed);
    const opened = await open(key, fromBase64Url(v.sealed), utf8(v.aad));
    expectEq(`open(${v.name})`, toBase64Url(opened), toBase64Url(plaintext));
    expectEq(`utf8(${v.name})`, fromUtf8(opened), v.plaintext);
  }

  return failures;
}
