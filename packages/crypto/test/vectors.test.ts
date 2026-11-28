// SPDX-License-Identifier: Apache-2.0
// Gate A check 3: vectors identical in Node, workerd and Chromium (Bun runs test/vectors.bun.ts).
import { expect, it } from 'vitest';
import { checkVectors } from './check-vectors.js';

const isWorkerd = globalThis.navigator?.userAgent === 'Cloudflare-Workers';

it('reproduces the independent Node-crypto vectors', async () => {
  expect(await checkVectors({ skipArgon2: isWorkerd })).toEqual([]);
}, 60_000);
