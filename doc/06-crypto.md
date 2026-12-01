# 06 Encryption and keys

All synced data is encrypted on the device. The server stores only ciphertext and wraps. Every change in this area needs maintainer review. Use only WebCrypto and hash-wasm, and never write custom primitives.

Phase 5 replaces the vault below with keys encrypted on the server (ADR-041). The vault sections go in P5-12.

## Server keys (Phase 5; ADR-041; `packages/crypto/src/keyring.ts`)

- **Master keys:** the Worker secret `KEY_ENCRYPTION_KEY` (an env var for the Docker build): `<id>:<32 random bytes, base64url>`, comma-separated, the first one current. An id is 1 to 16 lowercase letters or digits. Older entries only open what they sealed, so a new key takes over with no re-encryption. A missing or malformed secret is an error that never echoes it.
- **Sealing:** AES-256-GCM with a fresh 12-byte nonce (the `0x01 || nonce || ciphertext+tag` frame of Formats), and the associated data `codefree-key:v1:<user id>:<reference>`, where the reference is a connection id or `mcp:<server>`. A value copied to another user or reference fails to open.
- **Stored** as `<key id>.<base64url frame>` in D1. Keys up to 4,096 characters.
- **Who gets the plaintext:** only the user's signed-in devices (CLI, desktop app, VS Code), over TLS (P5-04). The website gets the hint: the last four characters.
- **Kept apart:** D1, Time Travel and the nightly backups hold only ciphertext; the secret is never in a backup (16-operations).

## Keys

| Key | What it is | Where it lives | Protects |
| --- | --- | --- | --- |
| Vault key | 32 random bytes, one per account | Unlocked devices only: OS keychain, SecretStorage, or a non-extractable WebCrypto key in IndexedDB | All items |
| Passphrase key | Argon2id of the passphrase | Never stored | The vault key (as a wrap) |
| Recovery key | 32 random bytes, shown once as 52 base32 characters in groups of 4 | With the user | The vault key (as a wrap) |
| Local master key | 32 random bytes per machine, made on first use | OS keychain | Items in local mode (no account), in the item format with user id `local`. Re-encrypted under the vault key at the first sign-in (05-accounts-sync.md) |

The server's `vault_key` row holds `wrap_passphrase`, `wrap_recovery`, `kdf {alg, m, t, p, salt}` and `key_version`.

## Formats

| Purpose | Algorithm |
| --- | --- |
| Items | AES-256-GCM. Random 96-bit nonce on every write, 128-bit tag |
| Wraps | AES-256-GCM under the wrapping key |
| KDF | Argon2id, m=64 MiB, t=3, p=1, 16-byte salt per account. Parameters are stored with the wrap |
| Catalog | Ed25519 |
| Tokens | 32 random bytes in base64url with a `cfk_` prefix. Store only the SHA-256 hash |

```
item     = 0x01 || nonce(12) || AES-GCM(vault_key, nonce, utf8(json{kind,schema_version,data}), aad)
aad      = "codefree:item:v1:" + user_id + ":" + item_id + ":" + key_version
wrap aad = "codefree:vault-key:v1:" + user_id + ":" + ("passphrase"|"recovery") + ":" + key_version
catalog  = base64url(Ed25519.sign(catalog_key, bytes of catalog.json as served))   # catalog.json.sig
```

The catalog's public keys are built into clients (`packages/catalog/src/keys.ts`). The private key exists only as the `CATALOG_SIGNING_KEY` Actions secret.

Use a fresh nonce on every write. Ciphertext is at most 16 KB, so split larger data into several items.

## Setup (first web sign-in)

1. The user picks a passphrase: at least 12 characters, zxcvbn score 3 or higher. Warn them it can't be reset.
2. The browser creates the vault key and the recovery key, then wraps the vault key twice: with the Argon2id key and with the recovery key.
3. The browser shows the recovery key. The user must download it or type back its last group.
4. `PUT /api/v1/vault` with the wraps and KDF parameters.

## Unlock

| Surface | How to unlock | How long it stays unlocked |
| --- | --- | --- |
| Web | Passphrase after sign-in | "Keep unlocked on this browser" is on by default (off if "shared computer" is ticked), using a non-extractable key in IndexedDB. Locks on sign-out, "Lock now", or after 30 days |
| CLI | After `login`, or `codefree unlock` | In the keychain until `lock` or `logout` |
| VS Code | Uses the CLI's vault. If it's locked, runs `codefree unlock` | Same as the CLI |

The recovery key works anywhere the passphrase is asked for.

## Change and recovery

- **Change the passphrase** from any unlocked device: rewrap and upload. Items don't change.
- **Forgotten passphrase:**
  - On an unlocked device, change it there.
  - Otherwise, unlock with the recovery key and set a new one.
- **Both lost and no device unlocked:** "Reset vault" deletes all items and creates a new vault. Devices can push their local data again.
- **Suspected compromise:**
  1. Choose "Rotate vault key". It creates a new key, re-encrypts all items, increments `key_version` and issues a new recovery key.
     - **Order** (`apps/web/src/lib/rotation.ts`):
       1. Check the passphrase, which stays the same, and that this browser can read every item.
       2. Re-encrypt every item in memory.
       3. Keep the current key in IndexedDB as "previous".
       4. Upload the new wraps. The server refuses if another device rotated first.
       5. Write the re-encrypted records to the outbox, switch keys and drop "previous".
     - **Interrupted rotation:** if the page stops between steps 4 and 5, the next unlock re-encrypts whatever "previous" still opens.
     - **Other devices** unlock again: the web asks, and the CLI shows unreadable items until `codefree unlock`.
  2. Revoke the other devices.
  3. Rotate the provider keys themselves.

## Credential lifecycle

1. **Add:**
   1. Test the key by listing models.
   2. Store a hint (`…abcd`).
   3. Encrypt and push.
2. **Use:** decrypt in memory for each request.
3. **Rotate:** in place. Remind the user about old keys.
4. **Delete:** push a tombstone.

**OAuth connections** (OpenRouter PKCE, Copilot device login):

- The refresh token is a credential item.
- Devices refresh it themselves and push the updated token.

## Plaintext rules

- Never log plaintext or send it to the API.
- UIs show hints only.
- Redact with `redactText`, `redactValue` and `cleanErrorMessage` from `@codefree/shared`.
- The CLI keeps the decrypted store in memory only, never on disk.
- Lock and sign-out wipe the vault key and any cached plaintext.
