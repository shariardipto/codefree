// SPDX-License-Identifier: Apache-2.0
// Builds dist/ from spike/ (the P0-11 sign-in check). P1-12 replaces this with the Vite build.
import { cpSync, rmSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const dist = new URL('dist/', root);
rmSync(dist, { recursive: true, force: true });
cpSync(new URL('spike/', root), dist, { recursive: true });
console.log('built dist/ (sign-in check page)');
