# 02 Architecture

```
AI:    tool ─► local gateway (CLI, 127.0.0.1:4141) ─► provider
       web Playground (browser) ─► provider          [browser-enabled providers only]
Sync:  device ◄─► Codefree API (Worker) ◄─► D1 + SyncHub DO   [ciphertext only]
```

## Components

| Component | Does | Runs on | Code |
| --- | --- | --- | --- |
| Codefree API | Google and GitHub sign-in, device sessions and list, CLI device grant, IDE connect, vault wraps, encrypted sync items, rate limits. Serves web files and the catalog as static assets | Worker (hosted) or Docker (self-host) | apps/api |
| D1 | Accounts, sessions, devices, vault wraps, sync items | Cloudflare D1 | packages/db (server) |
| SyncHub | One Durable Object per user. Holds that user's live sockets and pings them on change | DO with WebSocket Hibernation | apps/api, packages/platform/cloudflare |
| Web app | Account hub and Playground | Browser | apps/web |
| CLI | Sign-in, unlock, providers, chat, setup, gateway, sync, agent | User machine, one binary per OS | apps/cli |
| Local gateway | Translates, routes, fails over, logs usage locally | Inside the CLI | packages/gateway-core, adapters, canonical |
| Agent engine | Codefree's coding agent | Inside the CLI | packages/agent |
| VS Code extension | Agent panel. Runs `codefree serve --stdio` | Editor | apps/vscode |
| Catalog | Signed list of providers and models | Built by GitHub Actions. Served as a static asset, mirrored on a GitHub Release | registry/, packages/catalog |
| Discovery | `ops/endpoints.json`: API address and minimum client version | Raw file on GitHub | ops/ |
| Backups | D1 Time Travel (7 days) plus a nightly encrypted export | Cloudflare and a private GitHub repo | ops/backup |

These stay on the device:

- decrypted keys
- chats and Playground history
- usage logs and router state
- tool tokens
- every AI request

## Flows

- **F1 Sign up (web).**
  1. The user signs in with Google or GitHub OAuth.
  2. First time only: they create a passphrase. The browser makes a vault key and a recovery key, and uploads only the wraps (06-crypto.md).
  3. They add a provider, paste a key, and test it by listing models.
  4. The browser encrypts the key as an item and pushes it.
- **F2 New CLI.**
  1. `codefree login` gets a device code (RFC 8628). The user approves it in the browser, and the session goes to the keychain.
  2. The user enters the passphrase. The CLI unwraps the vault key into the keychain.
  3. It calls `bootstrap`, pulls everything, and opens the live socket.
- **F3 Agent request.**
  1. The tool sends the request to the gateway with its `cfk_` token.
  2. The gateway resolves the profile, filters models and routes.
  3. The adapter calls the provider, with the key decrypted in memory, and streams the reply back.
  4. The gateway writes a usage row. The API is never involved.
- **F4 Playground.**
  1. The web app must be unlocked. The user picks a browser-enabled connection.
  2. The browser calls the provider directly through `packages/adapters`.
  3. History is saved in IndexedDB.
- **F5 Sync from A to B.**
  1. Device A pushes an item, and the API assigns it a revision.
  2. SyncHub pings B's socket. B pulls changes since its own revision, decrypts them, and its gateway uses the new key.
  3. The web app keeps no socket. It pulls when it loads and when it gets focus.
- **F6 VS Code sign-in.**
  1. PKCE connect opens `/connect/vscode`.
  2. A `vscode://codefree.codefree/connect?code=&state=` link returns a code, which the extension exchanges for a session.
  3. The extension shares that session with the local CLI.
- **F7 API down, or out of quota.**
  - Everything local keeps working, and changes queue in the outbox.
  - Clients back off and show "Sync paused".

## Who sees what

| Party | Sees | Never sees |
| --- | --- | --- |
| API, D1, maintainer | Email, name, device names, item sizes, revisions, timestamps | Keys, tokens, prompts, replies, provider names, passphrase, vault key |
| Provider | Prompts and replies sent to it, the key, the user's IP | Anything about other providers |
| Backups repo | `age`-encrypted exports | Plaintext |

## Portability

One Hono app, built by `createApp(deps)`. Only the entry points differ:

| Entry | DB | Live | Rate limit | Jobs |
| --- | --- | --- | --- | --- |
| apps/api/src/entry.worker.ts | D1 | DO per user | DO counter or rate-limit binding | Cron Triggers |
| apps/api/src/entry.node.ts | SQLite file (WAL) | In-process hub | In-memory | Timer |

Moving off Cloudflare is covered in 16-operations.md.
