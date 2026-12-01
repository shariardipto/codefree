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
| sync | Read and change the settings document and keys; upload usage (devices only) | All |

## Settings document (ADR-042; `packages/sync/src/settings.ts`)

Each account has one JSON document of settings that every client reads and changes. It holds no secret: provider keys and MCP env values are in the encrypted key store (ADR-041; 06-crypto.md), and the document only names them.

- **Holds:** `connections` (id, provider, label, base URL when it isn't the registry's, `local`, `enabled`, the chosen `model`, the `models` turned on or none for all, the key's last four characters, the `paid_models` its provider answered "needs a paid plan" for, and a `paid_plan` warning when the key's reported limits are above the free plan's: ADR-045, ADR-046), `profiles`, `aliases`, `mcp_servers` (command, arguments, env names), `routing` (the model mode, Auto or Manual, and Manual's ordered on/off list: ADR-048) and `preferences` (small values by name). Model facts come from the catalog on each device, so the document never lists a provider's whole catalog.
- **Size:** 8 KB at most as JSON (ADR-044), with the reason when a change would pass it. Up to 50 connections, 50 profiles, 100 aliases and 30 MCP servers, and 100 keys.
- **Changes are data** (`SettingsChange`: connect, disconnect, enable, pick a model, set the models, set the key hint, mark a model paid or the key as a paid plan (a device keeps these marks and sends them with its next write: `apps/cli/src/free-marks.ts`), put or remove a profile, alias or MCP server, set a preference), applied by a pure `applyChange`. Disconnecting removes the connection's entries from profiles.
- **Versions:** every write carries the version the client read (`If-Match`). A stale one gets 412 `version_conflict`, and `updateSettings` reads again and re-applies the same changes, up to three times. A key's change moves the version too, so one version says whether anything changed.

## Sync

**Shared through the account:** the settings document and the keys it names.

**Local only:**

- `cfk_` tokens, router state, the usage log (its daily totals are uploaded: below)
- the desktop app's chat history, agent sessions, machine paths
- the models discovered on a machine, MCP approvals

**When clients read** (ADR-042, ADR-044; no live server and no polling):

| Client | Reads the settings |
| --- | --- |
| Dashboard | On start and on focus, at most every 10 minutes, and before a change |
| CLI | Before a command that uses them, at most every 10 minutes (`codefree sync` forces it), and before a change |
| Gateway | When a model isn't found or a provider refuses a key (at most every 5 minutes), and every 6 hours while in use |
| Desktop app, VS Code | Through the CLI. `codefree bridge` reads again after the app changes the settings or a key |

A read sends the version it has (`If-None-Match`); an unchanged document costs a 304. So a key added on one machine works on another on its first request: the gateway reads when the model is missing or the old key is refused (Gate B2, F2).

| Call | Purpose |
| --- | --- |
| `GET /api/v1/bootstrap` | App start: the account, this device, and the devices added lately |
| `GET /api/v1/settings[?keys=1]` | The document, its version (ETag) and the keys' hints; with `keys=1`, a device session also gets the key values |
| `PUT /api/v1/settings` | The whole document, with `If-Match` |
| `PUT`, `DELETE /api/v1/keys/:ref` | One key, sealed on the server |
| `POST /api/v1/usage` | A device's daily totals (ADR-043): its part of each day replaces the last upload, so a repeat never counts twice |
| `GET /api/v1/usage?days=` | The account's totals by day and model, and the latest balances |

**Failures:** a read that fails keeps the cached settings, and the next trigger tries again; there is no retry loop. On 401 the session is gone: sign in again. On 429, wait for `Retry-After`. On 412, read and re-apply (above).

**Signed out** (ADR-049, R4): every client needs an account.

- **CLI:** only `login`, help and version work; anything else stops with `auth_required` ("Not signed in. Run `codefree login` first."). `codefree bridge` also runs, as the desktop app's way to sign in, and answers every other request with a 401.
- **Gateway:** it doesn't start (`codefree gateway` is a command like the rest), and a running one answers every request with a 401 until the CLI signs in again.
- **Desktop app:** it shows only "Sign in with the CLI". **VS Code:** every command but sign-in and the log asks to sign in first.
- A signed-in device keeps working offline with what it last synced, until its session ends.
- Signing out takes the account's settings and keys off the machine.

**The first sign-in on a machine an older version set up without an account** (ADR-041, ADR-042, ADR-049):

1. The browser step, then the account's settings and keys come down. No passphrase, no question.
2. What the account lacks is added, with its keys: a connection unless the account has one with the same provider, URL and label; a profile, alias or MCP server unless the account has one by that name. A same-named one stays as the account has it, unless `--prefer local` (checked before the browser step).
3. `login --json` reports `merged: {connections, profiles, aliases, mcp_servers, already}`.

## Quotas (hosted; configurable)

| Limit | Value |
| --- | --- |
| Settings document | 8 KB |
| Keys per account | 100, up to 4,096 characters each |
| Usage | 90 days, at most 64 KB a month (re-measured for ADR-051: 10 models and 5 tools a day on two devices fit) |
| Devices | 10 |
| Reads per user (the app start, settings) | 20 a minute (burst limit through the rate-limit binding, ADR-023) |
| Writes per user (settings, keys, usage) | 20 a minute, counted apart |
| New accounts per IP | 5 a day |

Over a limit, the API returns 429 or 413 with an error code that names it (08-data-api.md).
