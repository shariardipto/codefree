// SPDX-License-Identifier: Apache-2.0
// Argon2id parameters and their bounds (doc/06-crypto.md, formats). No WebAssembly here, so the server can validate
// stored parameters without bundling the KDF.
import { fromBase64Url } from './encoding.js';
import { CryptoError } from './errors.js';

export interface KdfParams {
  alg: 'argon2id';
  /** Memory in KiB. */
  m: number;
  /** Iterations. */
  t: number;
  /** Parallelism. */
  p: number;
  /** 16+ random bytes, base64url. */
  salt: string;
}

/** m=64 MiB, t=3, p=1. Parameters are stored with each wrap so they can be raised later. */
export const DEFAULT_KDF = { alg: 'argon2id', m: 65_536, t: 3, p: 1 } as const;
export const SALT_BYTES = 16;

// Floors stop a downgrade; ceilings stop a hostile or corrupt record from exhausting the device.
const LIMITS = { mMin: 65_536, mMax: 1_048_576, tMin: 3, tMax: 10, pMin: 1, pMax: 4 } as const;

export function assertKdfParams(params: KdfParams): void {
  const ok =
    params.alg === 'argon2id' &&
    Number.isInteger(params.m) &&
    params.m >= LIMITS.mMin &&
    params.m <= LIMITS.mMax &&
    Number.isInteger(params.t) &&
    params.t >= LIMITS.tMin &&
    params.t <= LIMITS.tMax &&
    Number.isInteger(params.p) &&
    params.p >= LIMITS.pMin &&
    params.p <= LIMITS.pMax;
  if (!ok) throw new CryptoError('bad_kdf', 'KDF parameters out of range');
  if (fromBase64Url(params.salt).length < SALT_BYTES) throw new CryptoError('bad_kdf', 'salt too short');
}
