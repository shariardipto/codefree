# 08 Data model and API

There are two schemas in packages/db:

- `server/`: D1 or a SQLite file.
- `client/`: the CLI's local SQLite (bun:sqlite; migrations in `migrations/client`). The website keeps only its catalog cache, in IndexedDB (`client/idb.ts`, no library: `meta` and `catalog_cache`).

The CLI's connection, credential, profile, alias and MCP tables are rebuilt from the settings document, its keys, the catalog and the models discovered on the machine (`apps/cli/src/settings-sync.ts`), or kept on the machine in local mode.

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
| audit_log | id, user_id, action, device_id, created_at, meta JSON (no secrets) | Kept 90 days |
| rate_counter | PK(key, window_start), count | Exact counters for rare events (sign-ups per IP). The key is an HMAC, never a raw IP |
| user_settings | user_id PK, document (JSON, 8 KB at most), version, updated_at | ADR-042. Deleted with the user |
| usage_month | PK(user_id, month `YYYY-MM`), data JSON (by day of the month, then device: `[provider, model, input, output, requests, failures, average latency ms, average time to first token ms]`, and `tools`: `[tool, requests, failures]`; the latest balance per provider), version, updated_at | ADR-043, ADR-051. 64 KB at most; housekeeping drops months older than about 90 days. Deleted with the user |
| provider_key | PK(user_id, ref), sealed (`<key id>.<base64url>`), hint (last 4 characters), updated_at | ADR-041. `ref` is a connection id or `mcp:<server>:<NAME>`; 100 per user at most. Deleted with the user |

Generate the Better Auth tables with its CLI, and keep them in the Drizzle schema.

**D1 rules:**

- **User filter:** every query filters by the session's `user_id`.
- **Writes:** one statement each where they can be (a settings write is one conditional upsert; a key write seals, stores and bumps the version), or one `batch()`.
- **Reads:** indexed with LIMIT, averaging 20 rows or fewer per request.
- **Migrations:**
  - They live in packages/db/migrations/server and add things: new columns are nullable or have defaults.
  - A destructive change takes two steps and needs a decision record: first nothing uses it, then a migration drops it. `0005_drop_item_sync` dropped `vault_key`, `sync_item` and `sync_counter` once every client used the settings document (ADR-040 to ADR-042; the test accounts' data was reset, not migrated).
  - CI applies them with `wrangler d1 migrations apply`. Docker applies them on start.
- **Sharding:** when a database reaches 350 MB, new users get `user.shard` pointing to the next D1 database (10 free). The shard lookup lives inside the platform Database adapter.

## Client tables

| Table | Purpose | Comes from |
| --- | --- | --- |
| meta | Key/value: device_id, server URL, user_id, the cached settings document and its sealed keys, the day usage was last uploaded | This machine |
| connection | Provider ID or custom URL, label, enabled models, discovery results, health | The settings document |
| credential | connection_id, secret_enc (sealed under the local master key), key_source (`local`), hint, health, monthly budget | The keys |
| profile, profile_model | Name, mode, strategy, filters. Ordered models with weights | The settings document |
| model_alias | Name → profile or model | The settings document |
| setting | Routing, agent and client preferences | The settings document |
| mcp_server | MCP configs without machine paths: name, command, args, env (`{home}` and `{env:NAME}` placeholders) | The settings document |
| mcp_approval | server_id, fingerprint, approved_at: which MCP configs may run on this device (ADR-027) | This machine |
| local_manifest | kind, id, data, added_at: provider, tool and MCP server manifests added on this device (ADR-038) | This machine |
| local_tool_approval | tool_id, fingerprint, approved_at: which local tools' config and command this device approved (ADR-038) | This machine |
| local_token | cfk hash, tool, profile, scopes, created, expires, last_used, revoked | This machine |
| router_state | Snapshot of penalties, cooldowns and quotas | This machine |
| usage_log | One row per attempt: time, tool, provider, model, tokens, cost, latency, error class | This machine |
| catalog_cache | Catalog text as served, its signature and etag. Checked again on every read | This machine |
| chat, chat_message | CLI chat history | This machine |
| agent_session, agent_event | The coding agent's sessions (workspace, mode, model, state), with every event in order as JSON | This machine |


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
| GET /api/v1/bootstrap | sync | `{account, device, devices: {count, recent}}`. `recent` lists other devices added in the last 7 days, for the new-device banner. Same burst limit as settings reads |
| GET /api/v1/me | account | `{user, providers, quota: {devices: {used, limit}}}` |
| DELETE /api/v1/me | account (web) | `{confirm: <account email>}`. Deletes the account |
| GET /api/v1/devices | devices | List |
| PATCH /api/v1/devices/:id | devices | `{name}`. Web sessions rename any device; other devices rename only themselves |
| DELETE /api/v1/devices/:id | devices (web) | Revoke and end its session |
| POST /api/v1/connect/start | devices (web) | `{state, challenge}` (S256) → `{code, expires_at}`. The code has 8 characters, lasts 10 minutes and works once |
| POST /api/v1/connect/exchange | Code + state + verifier | `{code, state, verifier, name?}` → `{token, device_id, expires_at}` |
| GET /api/v1/settings[?keys=1] | Any session | `{settings, version, keys: [{ref, hint, value?, unreadable?}], lists: {<connection>: {models, error?, listed_at}}}`; `lists` holds the free models each connection's provider listed with its key (ADR-047). ETag `"<version>"` (or `"<version>-k"` with keys); `If-None-Match` answers 304. `value` only for a device session (CLI, desktop, VS Code) asking with `keys=1`, never for the website. A per-user burst limit (05, quotas) |
| PUT /api/v1/settings | Any session | `{settings}` with `If-Match: "<version read>"` (`"0"` for the first write) → `{version}`. A stale version gets 412 `version_conflict`; past 8 KB, 413 |
| POST /api/v1/models/refresh | Any session | `{connection?}` → `{refreshed, version?}`. Lists one connection's models again with its key, or, with no connection, up to five whose list is over a day old (the dashboard sends one as it opens). Only the free list's model-list address is called: 5-second timeout, 2 MB cap, no redirect. `PUT /api/v1/keys/<connection>` lists the same way in its own request. A failure is saved as the list's `error`, never with the key |
| PUT /api/v1/keys/:ref | Any session | `{key}` → `{ref, hint, version}`. Sealed under `KEY_ENCRYPTION_KEY` (06-crypto, server keys); bumps the settings version. 503 `unavailable` when the secret isn't set |
| POST /api/v1/usage | Device session | `{days: [{day, usage: [{provider, model, input_tokens, output_tokens, requests}]}], balances?: [{provider, remaining, unit, checked}]}`: up to 40 days in the last 90, 100 entries a day. The device's part of each day is replaced, so a repeat never counts twice. One write per month touched. The website gets 403 |
| GET /api/v1/usage?days= | Any session | 1 to 90 days (30 by default) → `{from, to, days: [{day, input_tokens, output_tokens, requests}], by_model: [...], balances: [...]}`, added up across devices |
| DELETE /api/v1/keys/:ref | Any session | → `{removed, version}`; 404 if there's no such key |

Error body: `{ "error": { "code", "message", "retry_after"? } }`

| Code | HTTP |
| --- | --- |
| unauthorized | 401 |
| forbidden | 403 (missing scope, or blocked user) |
| not_found | 404 |
| invalid_request | 400 (the message names the field) |
| version_conflict | 412 (a settings write with a version that's no longer current: read again and re-apply) |
| item_too_large, quota_exceeded | 413 |
| rate_limited, daily_quota | 429, with retry_after. For daily_quota it points to 00:00 UTC |
| internal | 500 (no internal details) |
| unavailable | 503 (the server lacks something it needs, such as `KEY_ENCRYPTION_KEY`) |

The gateway API is in 04-gateway.md.
