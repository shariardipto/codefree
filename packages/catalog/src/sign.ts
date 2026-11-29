// SPDX-License-Identifier: Apache-2.0
// Ed25519 signatures over the exact bytes of catalog.json (doc/04-gateway.md, catalog; doc/06-crypto.md, formats).
// The signature is detached: `catalog.json.sig` holds the 64-byte signature in base64url. WebCrypto only.
import { fromBase64Url, toBase64Url, utf8 } from '@codefree/crypto/encoding';

const ED25519 = { name: 'Ed25519' } as const;

/** A new signing key pair: the raw public key and the PKCS #8 private key, both base64url. */
export async function generateSigningKey(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])) as CryptoKeyPair;
  return {
    publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    privateKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))),
  };
}

/** The base64url signature of `body` (the catalog text exactly as it will be served). */
export async function signCatalog(body: string, privateKey: string): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', fromBase64Url(privateKey.trim()), ED25519, false, [
    'sign',
  ]);
  return toBase64Url(new Uint8Array(await crypto.subtle.sign(ED25519, key, utf8(body))));
}

/** True if one of the trusted keys signed exactly these bytes. Malformed signatures and keys never verify. */
export async function verifyCatalog(
  body: string,
  signature: string,
  publicKeys: readonly string[],
): Promise<boolean> {
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = fromBase64Url(signature.trim());
  } catch {
    return false;
  }
  if (sig.length !== 64) return false;
  const data = utf8(body);
  for (const publicKey of publicKeys) {
    try {
      const key = await crypto.subtle.importKey('raw', fromBase64Url(publicKey), ED25519, false, ['verify']);
      if (await crypto.subtle.verify(ED25519, key, sig, data)) return true;
    } catch {
      // A malformed key: try the next one.
    }
  }
  return false;
}
