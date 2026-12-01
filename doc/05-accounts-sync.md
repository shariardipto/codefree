# 05 Accounts, devices, sync

## Sign-in

- **Providers:** Google (`openid email profile`) and GitHub (`read:user user:email`), through Better Auth.
- **Cloudflare (later):** needs a domain. Scope `user-details.read`. Never auto-linked.
- **Google on workers.dev:** works while the app is in Testing. Publishing it for everyone is still open (15-open-questions.md Q1).
- **Linking:**
  - Accounts auto-link only when the _verified_ emails match. This is Better Auth's default.
  - `trustedProviders` stays empty.
  - After the first sign-in, prompt the user to link the other provider.
- **Account deletion:** web only, after the user types the account email. It deletes every row for the user. Devices keep their local copies.

## Device sessions

| Surface | Flow | Stored in |
| --- | --- | --- |
| Web | OAuth. Cookie is HttpOnly, Secure, SameSite=Lax, same origin | Browser |
| CLI | RFC 8628 device grant (Better Auth plugin) | OS keychain, or a 0600 file as fallback |
| VS Code | PKCE connect, shared with the local CLI | SecretStorage |
| ACP, desktop (P3) | Reuse the CLI session. The desktop's account calls go through `codefree bridge --stdio`, so the token stays in the CLI | None of their own |

- **Checked every request:** each session is an opaque token checked against D1, so revoking is instant and no refresh calls are needed.
- **Expiry:** sessions expire after 60 days without use. Renewal happens at most once a day (`updateAge`).
- **Device rows:**
  - The name comes from `describeDevice` (the OS and the client's name).
  - `last_seen_at` is written at most once a day (ADR-044: writes are the scarce D1 limit).
  - At most 10 devices per account: devices that aren't revoked and still have a session. Browsers can always sign in, because the web is where devices get revoked. CLI and IDE sign-ins are refused at the cap.
  - A device's kind comes from where its session started: an OAuth callback means web, `/device/token` means CLI, and IDE connect means vscode. The kind decides the permissions.
- **CLI approval:** the signed-in web page first looks the code up (`GET /api/auth/device?user_code=`), shows it, and then approves or denies it.
- **New-device notice:** there's no email. Instead, other devices show a "New device… [Revoke]" banner.

| Scope | Allows | Who has it |
| --- | --- | --- |
| account | Read and update the account. Delete it (web only) | Web |
| devices | List devices (everyone). Revoke, approve CLI codes and IDE connect (web only) | Web. CLI and IDE are read-only |
| sync | Pull, push, live socket, read and replace the vault | All |

## Settings document (Phase 5; ADR-042; `packages/sync/src/settings.ts`)

Phase 5 replaces item sync (below) with one JSON document per user. It holds no secret: provider keys and MCP env values are in the encrypted key store (ADR-041), and the document only names them.

- **Holds:** `connections` (id, provider, label, base URL when it isn't the registry's, `local`, `enabled`, the chosen `model`, the `models` turned on or none for all, the key's last four characters), `profiles`, `aliases`, `mcp_servers` (command, arguments, env names) and `preferences` (small values by name). Model facts come from the catalog on each device, so the document never lists a provider's whole catalog.
- **Size:** 8 KB at most as JSON (ADR-044), with the reason when a change would pass it. Up to 50 connections, 50 profiles, 100 aliases and 30 MCP servers.
- **Changes are data** (`SettingsChange`: connect, disconnect, enable, pick a model, set the models, set the key hint, put or remove a profile, alias or MCP server, set a preference), applied by a pure `applyChange`. Disconnecting removes the connection's entries from profiles.
- **Writes** carry the version the client read. On a conflict, `updateSettings` reads again and re-applies the same changes, up to three times.

## Sync

**Synced, as encrypted items:**

- connections, credentials, profiles, aliases
- routing preferences, agent settings and permissions
- MCP configs, without local paths
- client preferences

**Local only:**

- `cfk_` tokens, router state, usage logs
- chat and Playground history
- agent sessions, machine paths

**Server item fields:**

- `item_id` (UUID from the client)
- `rev` (a per-user counter assigned by the server)
- `updated_at` (client time in ms)
- `deleted`
- `ciphertext` (up to 16 KB; format in 06-crypto.md)
- `device_id`

**Inside the ciphertext:** `{ kind, schema_version, data }`, where kind is one of connection | credential | profile | alias | routing | agent_settings | mcp_server | preference. Use one item per connection, credential and profile. The formats every client shares are in `packages/sync/src/items.ts`.

| Call | Purpose |
| --- | --- |
| `GET /api/v1/bootstrap?since=` | App start: account, vault status, devices summary, first page of changes |
| `GET /api/v1/sync/pull?since=&limit=200` | Returns `{ rev, items[], more }` |
| `POST /api/v1/sync/push` | Up to 50 items `{item_id, updated_at, deleted, ciphertext}`. Returns `{ rev, results[{item_id, status: ok\|stale, current?}] }` |
| `GET /api/v1/sync/live` | WebSocket to the user's SyncHub |

**Conflicts:**

- The last write wins per item, by `updated_at`. A tie goes to the higher `device_id`.
- If a push is older than the stored item, the server returns `stale` with the current item, and the client keeps the server copy.
- **Enforced in the write:** the upsert only overwrites when the incoming item wins. So two pushes racing for the same item can never store the older one, and revisions come from the counter inside the same batch (`packages/sync/src/server/push.ts`).
- **Clock skew:** an item may claim to be at most 1 h in the future. Anything later is refused as `invalid_request`.
- **Outbox:** clients push from it and clear entries when they're acknowledged. If a record changed again while its push was in flight, it stays in the outbox. A push doesn't advance the client's `last_rev`; the next pull brings the client's own items back, harmlessly.
- **Engine:** `SyncEngine` in packages/sync owns the merge rule. Stores only get and put records, so the SQLite, IndexedDB and memory stores can't diverge.
- **Restore case:** if the server's `rev` is lower than the client's last known one, the client re-pushes its newer local items.
- **Tombstones** are purged after 30 days.

**Live updates** (the Docker server uses `NodeLiveHub`, an in-process hub with the same messages and the same session check):

- The CLI, desktop app and VS Code keep one socket open while running.
- They send protocol pings every 30 s (not billed), and never app-level heartbeats.
- After a push, the Worker notifies SyncHub, which sends `{"t":"rev","rev":N}` to the other sockets. Those devices then pull.
- **The CLI's gateway** holds the socket while it runs (`apps/cli/src/live.ts`). On a ping it pulls, rebuilds the readable tables and reloads its routes, so a key added elsewhere works within seconds (Gate B2).
- The web app has no socket. It pulls on load, on focus (at most once per 5 min), and after its own pushes.

**Failures:**

- On a network error, 429 or 5xx, back off from 2 s up to 10 min with jitter, and show "Sync paused".
- On 401 or 403, or any other 4xx such as `quota_exceeded`, stop and tell the user. Retrying can't help.
- On `429 daily_quota`, wait until `Retry-After` (00:00 UTC).

**Local mode** (no account, R4):

- Items use the usual format under the local master key (06-crypto.md), bound to the user id `local`. Nothing syncs, and the CLI and gateway work as usual.
- Signing out returns an install to local mode. The account's records stay on the machine, encrypted and hidden, until the next sign-in.

**Signing in after using local mode:**

1. Before the browser step, the CLI checks it can unlock the vault. Outside a terminal it also needs `--merge`.
2. After sign-in, it unlocks the vault and syncs the account. Records under the local key are never pushed, and a server reset doesn't remove them.
3. It compares the local items with the account's items:
   - A connection with the same provider, URL and key (or no key on either side) is already there. It is left out, and local profiles point at the account's copy.
   - A profile or alias with a name the account already uses is a conflict if its contents differ. The user picks a winner: `l` or `s` at the prompt, or `--prefer local|server`. Server is the default. A local winner replaces the account's item under the account's item id.
   - Everything else is new.
4. It offers the upload ("Upload 1 connection and 2 profiles from this machine to …? [Y/n]"). `--merge` skips the question.
5. It re-encrypts the chosen items with the vault key, drops the local records, and pushes.

If the user declines, the account has no vault, the passphrase is wrong, or the sync fails, the CLI signs out again. The local setup is left as it was. A sign-in that stopped half way blocks `sync` (`merge_pending`) until `codefree login` runs again.

## Quotas (hosted; configurable)

| Limit | Value |
| --- | --- |
| Items per user | 300 |
| Item size | 16 KB |
| Storage per user | 256 KB |
| Devices | 10 |
| Pushes per user | 120 an hour |
| Pulls and bootstraps per user | 20 a minute (burst limit through the rate-limit binding, ADR-023) |
| New accounts per IP | 5 a day |

Over a limit, the API returns 429 or 413 with an error code that names it (08-data-api.md).
