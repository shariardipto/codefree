# 06 Encryption and keys

Provider keys are encrypted at rest everywhere: on the server under a key only the Worker holds, and on each device under that device's own key (ADR-041). There is no passphrase, vault or recovery key: signing in is the only step. Every change in this area needs maintainer review. Use only WebCrypto, and never write custom primitives.

## Server keys (ADR-041; `packages/crypto/src/keyring.ts`)

- **Master keys:** the Worker secret `KEY_ENCRYPTION_KEY` (an env var for the Docker build): `<id>:<32 random bytes, base64url>`, comma-separated, the first one current. An id is 1 to 16 lowercase letters or digits. Older entries only open what they sealed, so a new key takes over with no re-encryption (16-operations, R3a). A missing or malformed secret is an error that never echoes it.
- **Sealing:** AES-256-GCM with a fresh 12-byte nonce (the `0x01 || nonce || ciphertext+tag` frame of Formats), and the associated data `codefree-key:v1:<user id>:<reference>`, where the reference is a connection id or `mcp:<server>:<NAME>`. A value copied to another user or reference fails to open.
- **Stored** as `<key id>.<base64url frame>` in D1 (`provider_key`). Keys up to 4,096 characters.
- **Who gets the plaintext:** only the user's signed-in devices (CLI, desktop app, VS Code), over TLS, with `GET /api/v1/settings?keys=1`. The website gets the hint: the last four characters.
- **Kept apart:** D1, Time Travel and the nightly backups hold only ciphertext; the secret is never in a backup (16-operations).

## Device keys

| Key | What it is | Where it lives | Protects |
| --- | --- | --- | --- |
| Local master key | 32 random bytes per machine, made on first use (`apps/cli/src/local-key.ts`) | OS keychain, or a 0600 file where there is none | The CLI's copy of provider keys and MCP values, sealed in the item format with user id `local`, signed in or not |
| Tool tokens | `cfk_` + 32 random bytes, base64url | The tool's own config; the CLI keeps only the SHA-256 hash | The local gateway |

The desktop app and VS Code use the CLI's copy through the CLI, so a key is sealed once per machine.

## Formats

| Purpose | Algorithm |
| --- | --- |
| Values at rest on a device (items) | AES-256-GCM. Random 96-bit nonce on every write, 128-bit tag |
| Provider keys on the server | AES-256-GCM under the current master key (Server keys) |
| Catalog | Ed25519 |
| Tokens | 32 random bytes in base64url with a `cfk_` prefix. Store only the SHA-256 hash |

```
item     = 0x01 || nonce(12) || AES-GCM(local_master_key, nonce, utf8(json{kind,schema_version,data}), aad)
aad      = "codefree:item:v1:" + user_id + ":" + item_id + ":" + key_version
key      = key_id + "." + base64url(0x01 || nonce(12) || AES-GCM(master_key, nonce, utf8(secret), key_aad))
key_aad  = "codefree-key:v1:" + user_id + ":" + reference
catalog  = base64url(Ed25519.sign(catalog_key, bytes of catalog.json as served))   # catalog.json.sig
```

The item format's test vector comes from Node's own AES-GCM (`packages/crypto/scripts/gen-vectors.mjs`) and is checked in Node, workerd, Chromium and Bun (Gate A3). The catalog's public keys are built into clients (`packages/catalog/src/keys.ts`). The private key exists only as the `CATALOG_SIGNING_KEY` Actions secret.

Use a fresh nonce on every write. An item's ciphertext is at most 16 KB.

## Credential lifecycle

1. **Add:**
   1. Test the key by listing models, unless a model is named.
   2. `PUT /api/v1/keys/:ref` (the server seals it and keeps the hint), then the settings document names the connection. Without an account, the CLI seals it locally only.
2. **Use:** the CLI reads the keys with the settings and seals them under the local master key; the gateway decrypts one in memory for each request.
3. **Replace:** `PUT` the new key. The version moves, so every device reads it on its next read; a gateway whose key is refused reads at once (ADR-044).
4. **Delete:** `DELETE /api/v1/keys/:ref`, and the connection leaves the document.

## Plaintext rules

- Never log plaintext. Provider keys go to the API only to be sealed, and come back only to the user's devices.
- UIs show hints only.
- Redact with `redactText`, `redactValue` and `cleanErrorMessage` from `@codefree/shared`.
- The CLI decrypts a key in memory for one request and never writes it unsealed.
- Sign-out forgets the cached settings and keys (`forgetSettings`).
