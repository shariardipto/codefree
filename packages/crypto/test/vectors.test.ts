// SPDX-License-Identifier: Apache-2.0
// Gate A check 3: vectors identical in Node, workerd and Chromium (Bun runs test/vectors.bun.ts).
import { expect, it } from 'vitest';
import { checkVectors } from './check-vectors.js';

it('reproduces the independent Node-crypto vectors', async () => {
  expect(await checkVectors()).toEqual([]);
}, 60_000);
