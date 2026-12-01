# 08 Data model and API

There are two schemas in packages/db:

- `server/`: D1 or a SQLite file.
- `client/`: local SQLite (bun:sqlite in the CLI; migrations in `migrations/client`). The web app keeps the same rows in IndexedDB (`client/idb.ts`, no library), without the CLI-only tables (local_token, chat, chat_message), plus playground_history.

The sync engine stores `sync_record` and `outbox` through a `SyncStore` (memory, SQLite and IndexedDB, all passing one contract suite). The other client tables are the readable projection, rebuilt from records once the vault is unlocked.

## Server tables

| Table | Columns | Notes |
| --- | --- | --- |
| user | id, email, email_verified, name, image, created_at, updated_at, blocked_at, shard | Better Auth plus extra fields |
| account | id, user_id, provider_id (google\|github), account_id, tokens | Better Auth |
| session | id, user_id, token, expires_at, ip_address, user_agent, created_at, updated_at | Better Auth. One per device |
| verification | id, identifier, value, expires_at | Better Auth (OAuth state) |
| device_code | Defined by the Better Auth device-authorization plugin | Expires in 30 min |
| device | id, user_id, session_id, kind (web\|cli\|vscode\|desktop), name, platform, created_at, last_seen_at, revoked_at |  |
| connect_code | code_hash, user_id, challenge, state, expires_at, used_at | IDE PKCE. 10 min, single use |
| vault_key | user_id PK, key_version, kdf JSON, wrap_passphrase TEXT, wrap_recovery TEXT, updated_at | Wraps are base64url (tiny; the API sends them as base64url) |
| sync_item | PK(user_id, item_id), rev, updated_at, deleted, size, ciphertext BLOB ≤ 16 KB, device_id | Index on (user_id, rev) |
| sync_counter | user_id PK, rev, items, bytes | Written in the same `batch()` as the items |
| audit_log | id, user_id, action, device_id, created_at, meta JSON (no secrets) | Kept 90 days |
| user_settings | user_id PK, document (JSON, 8 KB at most), version, updated_at | Phase 5 (ADR-042). Deleted with the user |
| usage_month | PK(user_id, month `YYYY-MM`), data JSON (by day of the month, then device: `[provider, model, input, output, requests]`; the latest balance per provider), version, updated_at | Phase 5 (ADR-043). 32 KB at most; housekeeping drops months older than about 90 days. Deleted with the user |
| provider_key | PK(user_id, ref), sealed (`<key id>.<base64url>`), hint (last 4 characters), updated_at | Phase 5 (ADR-041). `ref` is a connection id or `mcp:<server>:<NAME>`; 100 per user at most. Deleted with the user |

Generate the Better Auth tables with its CLI, and keep them in the Drizzle schema.

**D1 rules:**

- **User filter:** every query filters by the session's `user_id`.
- **Writes:** go through `batch()`. A push writes its items, the counter and the audit row in one batch.
- **Reads:** indexed with LIMIT, averaging 20 rows or fewer per request.
- **Migrations:**
  - They live in packages/db/migrations/server and only ever add things: new columns are nullable or have defaults.
  - A destructive change takes two steps and needs a decision record.
  - CI applies them with `wrangler d1 migrations apply`. Docker applies them on start.
- **Sharding:** when a database reaches 350 MB, new users get `user.shard` pointing to the next D1 database (10 free). The shard lookup lives inside the platform Database adapter.

## Client tables

| Table | Purpose | Synced as |
| --- | --- | --- |
| meta | Key/value: device_id, server URL, user_id, last_rev, vault state | Not synced |
| sync_record | item_id, updated_at, deleted, ciphertext (base64url), device_id: the synced items exactly as on the wire. The kind is inside the ciphertext | (is the sync layer) |
| connection | Provider ID or custom URL, label, enabled models, discovery results, health | connection |
| credential | connection_id, secret_enc (encrypted at rest), key_source (vault \| local), hint, health, monthly budget | credential |
| profile, profile_model | Name, mode, strategy, filters. Ordered models with weights | profile |
| model_alias | Name → profile or model | alias |
| setting | Routing, agent and client preferences | routing, agent_settings, preference |
| mcp_server | MCP configs without machine paths: name, command, args, env (`{home}` and `{env:NAME}` placeholders) | mcp_server |
| mcp_approval | server_id, fingerprint, approved_at: which MCP configs may run on this device (ADR-027) | Not synced |
| local_manifest | kind, id, data, added_at: provider, tool and MCP server manifests added on this device (ADR-038) | Not synced |
| local_tool_approval | tool_id, fingerprint, approved_at: which local tools' config and command this device approved (ADR-038) | Not synced |
| outbox | item_id, seq: pending local changes, oldest first. Deleting a record clears its entry | Not synced |
| local_token | cfk hash, tool, profile, scopes, created, expires, last_used, revoked | Not synced |
| router_state | Snapshot of penalties, cooldowns and quotas | Not synced |
| usage_log | One row per attempt: time, tool, provider, model, tokens, cost, latency, error class | Not synced |
| catalog_cache | Catalog text as served, its signature and etag. Checked again on every read | Not synced |
| chat, chat_message | CLI chat history | Not synced |
| agent_session, agent_event | The coding agent's sessions (workspace, mode, model, state), with every event in order as JSON | Not synced |
| playground_history | Web only (IndexedDB) | Not synced |


## Hosted API (apps/api)

- **Transport:** JSON over HTTPS. Versioned in the path, and only additive changes within v1.
- **Generated:** OpenAPI 3.1 and packages/sdk come from the Zod schemas.

| Method and path | Scope | Purpose |
| --- | --- | --- |
| GET / (and other static files) | None | Web app (static asset) |
| GET /catalog/v1/catalog.json, .sig | None | Catalog (static) |
| GET /privacy, /terms | None | Static pages |
| /api/auth/* | Varies | Better Auth, deny by default (`authRouteRule` in packages/auth): social sign-in, callbacks, get-session, sign-out, device code, token, lookup, approve and deny, and linking. Anything else returns 404 |
| GET /api/v1/health | None | Uptime check. No DB access |
| GET /api/v1/bootstrap?since= | sync | `{account, device, vault: {key_version, updated_at} \| null, devices: {count, recent}, changes}`. `recent` lists other devices added in the last 7 days, for the new-device banner. `changes` is a pull page |
| GET /api/v1/me | account | `{user, providers, quota: {items, bytes, devices}}`, each `{used, limit}` |
| DELETE /api/v1/me | account (web) | `{confirm: <account email>}`. Deletes the account |
| GET /api/v1/devices | devices | List |
| PATCH /api/v1/devices/:id | devices | `{name}`. Web sessions rename any device; other devices rename only themselves |
| DELETE /api/v1/devices/:id | devices (web) | Revoke and end its session |
| POST /api/v1/connect/start | devices (web) | `{state, challenge}` (S256) → `{code, expires_at}`. The code has 8 characters, lasts 10 minutes and works once |
| POST /api/v1/connect/exchange | Code + state + verifier | `{code, state, verifier, name?}` → `{token, device_id, expires_at}` |
| GET /api/v1/vault | sync | Wraps and KDF parameters |
| PUT /api/v1/vault | sync | `{key_version, previous_key_version, kdf, wrap_passphrase, wrap_recovery}`. Create: previous null and version 1. Rewrap: the same version. Rotate: version + 1, web only. A mismatch with the stored version returns 409 `stale_vault` |
| POST /api/v1/vault/reset | account (web) | `{confirm: <account email>}`. Deletes the items and the vault, and sets a purge point so every device resyncs (pull `reset: true`) |
| GET /api/v1/sync/pull?since=&limit= | sync | `{rev, items[], more, reset}`. Items are `{item_id, rev, updated_at, deleted, ciphertext (base64url) \| null, device_id}` |
| POST /api/v1/sync/push | sync | `{items: [{item_id, updated_at, deleted, ciphertext \| null}]}`: up to 50, each item_id once, ciphertext null exactly for deletions. Returns `{rev, results: [{item_id, status: ok, rev} \| {item_id, status: stale, current}]}` |
| GET /api/v1/sync/live | sync | WebSocket to SyncHub |
| GET /api/v1/settings[?keys=1] | Any session | Phase 5. `{settings, version, keys: [{ref, hint, value?, unreadable?}]}`. ETag `"<version>"` (or `"<version>-k"` with keys); `If-None-Match` answers 304. `value` only for a device session (CLI, desktop, VS Code) asking with `keys=1`, never for the website. Same burst limit as pulls |
| PUT /api/v1/settings | Any session | Phase 5. `{settings}` with `If-Match: "<version read>"` (`"0"` for the first write) → `{version}`. A stale version gets 412 `version_conflict`; past 8 KB, 413 |
| PUT /api/v1/keys/:ref | Any session | Phase 5. `{key}` → `{ref, hint, version}`. Sealed under `KEY_ENCRYPTION_KEY` (06-crypto, server keys); bumps the settings version. 503 `unavailable` when the secret isn't set |
| POST /api/v1/usage | Device session | Phase 5. `{days: [{day, usage: [{provider, model, input_tokens, output_tokens, requests}]}], balances?: [{provider, remaining, unit, checked}]}`: up to 40 days in the last 90, 100 entries a day. The device's part of each day is replaced, so a repeat never counts twice. One write per month touched. The website gets 403 |
| GET /api/v1/usage?days= | Any session | Phase 5. 1 to 90 days (30 by default) → `{from, to, days: [{day, input_tokens, output_tokens, requests}], by_model: [...], balances: [...]}`, added up across devices |
| DELETE /api/v1/keys/:ref | Any session | Phase 5. → `{removed, version}`; 404 if there's no such key |

Error body: `{ "error": { "code", "message", "retry_after"? } }`

| Code | HTTP |
| --- | --- |
| unauthorized | 401 |
| forbidden | 403 (missing scope, or blocked user) |
| not_found | 404 |
| invalid_request | 400 (the message names the field) |
| stale_vault | 409 |
| version_conflict | 412 (a settings write with a version that's no longer current: read again and re-apply) |
| item_too_large, quota_exceeded | 413 |
| rate_limited, daily_quota | 429, with retry_after. For daily_quota it points to 00:00 UTC |
| internal | 500 (no internal details) |
| unavailable | 503 (the server lacks something it needs, such as `KEY_ENCRYPTION_KEY`) |

The gateway API is in 04-gateway.md.
