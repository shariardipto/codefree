// SPDX-License-Identifier: Apache-2.0
// The catalog signing keys clients trust: raw Ed25519 public keys, base64url (doc/06-crypto.md; rotation in
// doc/16-operations.md). The private key lives only in the CATALOG_SIGNING_KEY Actions secret.
// Written by `pnpm --filter @codefree/catalog run catalog keygen`. During a rotation both keys are listed for one release.
export const CATALOG_PUBLIC_KEYS: readonly string[] = ['AHxiY2L_8WDGXXWDtMwTe4D2yF9CAs4W09J4szVuJok'];
