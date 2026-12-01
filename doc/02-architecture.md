# 02 Architecture

```
AI:        tool ─► local gateway (CLI, 127.0.0.1:4141) ─► provider
           desktop app's chat ─► the app ─► local gateway ─► provider
Settings:  device ◄─► Codefree API (Worker) ◄─► D1   [keys sealed under a key only the Worker holds]
```

## Components

| Component | Does | Runs on | Code |
| --- | --- | --- | --- |
| Codefree API | Google and GitHub sign-in, device sessions and list, CLI device grant, IDE connect, the settings document, provider keys sealed on the server, daily usage totals, rate limits. Serves the website and the catalog as static assets | Worker (hosted) or Docker (self-host) | apps/api |
| D1 | Accounts, sessions, devices, settings documents, sealed keys, usage totals | Cloudflare D1 | packages/db (server) |
| Website | Landing, download and setup pages (static files), and the signed-in dashboard: providers and keys, models, usage, profiles, settings. Runs no AI (ADR-040) | Browser | apps/web |
| Desktop app | The dashboard and a chat, on the bundled CLI's session and gateway | User machine (Windows) | apps/desktop |
| CLI | Sign-in, providers, models, chat, setup, gateway, agent | User machine, one binary per OS | apps/cli |
| Local gateway | Translates, routes, fails over, logs usage locally | Inside the CLI | packages/gateway-core, adapters, canonical |
| Agent engine | Codefree's coding agent | Inside the CLI | packages/agent |
| VS Code extension | Agent panel; connects providers and picks models through the CLI. Runs `codefree serve --stdio` | Editor | apps/vscode |
| Catalog | Signed list of providers and models | Built by GitHub Actions. Served as a static asset, mirrored on a GitHub Release | registry/, packages/catalog |
| Discovery | `ops/endpoints.json`: API address and minimum client version | Raw file on GitHub | ops/ |
| Backups | D1 Time Travel (7 days) plus a nightly encrypted export | Cloudflare and a private GitHub repo | ops/backup |

These stay on the device:

- decrypted keys (the CLI keeps its copy sealed under the machine's local master key)
- chats, agent sessions
- usage logs and router state (only daily totals are uploaded, ADR-043)
- tool tokens
- every AI request

## Flows

- **F1 Sign up (web).**
  1. The user signs in with Google or GitHub OAuth. That is the only step: no passphrase (ADR-041).
  2. They pick a provider, paste a key and pick a model. The key goes to `PUT /api/v1/keys/:ref`, sealed on the server; the settings document names the connection.
- **F2 New CLI.**
  1. `codefree login` gets a device code (RFC 8628). The user approves it in the browser, and the session goes to the keychain.
  2. It reads the settings and keys (`GET /api/v1/settings?keys=1`), seals the keys under the machine's local master key, and adds what it had in local mode.
- **F3 Agent request.**
  1. The tool sends the request to the gateway with its `cfk_` token.
  2. The gateway resolves the profile, filters models and routes.
  3. The adapter calls the provider, with the key decrypted in memory, and streams the reply back.
  4. The gateway writes a usage row. The API is never involved.
- **F4 Desktop chat.**
  1. The app's page asks its own origin (`/gateway/*`); the app's main process passes the two calls the chat makes to the local gateway, with a token the CLI minted for it.
  2. History stays in the app.
- **F5 A change from A reaches B.**
  1. Device A writes the settings or a key; the version moves.
  2. B reads on its next start, focus or command (at most every 10 minutes), and its gateway reads when a model is missing or a key is refused, so a new key works on B's first request (ADR-042, ADR-044). There is no live server.
- **F6 VS Code sign-in.**
  1. PKCE connect opens `/connect/vscode`.
  2. A `vscode://codefree.codefree/connect?code=&state=` link returns a code, which the extension exchanges for a session.
  3. The extension shares that session with the local CLI.
- **F7 API down, or out of quota.**
  - Everything local keeps working on the cached settings; a change waits until the API answers.
  - Clients don't retry in a loop: the next start, command or the gateway's next read tries again.

## Who sees what

| Party | Sees | Never sees |
| --- | --- | --- |
| API, D1, maintainer | Email, name, device names, the settings document (providers, labels, chosen models, MCP commands), key hints, daily usage totals by provider and model, timestamps | Prompts, replies, tool tokens. Provider keys are sealed in D1 under `KEY_ENCRYPTION_KEY`, which only the Worker holds; it opens them only to send them to the user's own devices, and never logs them (ADR-041) |
| Provider | Prompts and replies sent to it, the key, the user's IP | Anything about other providers |
| Backups repo | `age`-encrypted exports (keys still sealed inside) | Plaintext |

## Portability

One Hono app, built by `createApp(deps)`. Only the entry points differ:

| Entry | DB | Rate limit | Jobs |
| --- | --- | --- | --- |
| apps/api/src/entry.worker.ts | D1 | Rate-limit binding | Cron Triggers |
| apps/api/src/entry.node.ts | SQLite file (WAL) | In-memory | Timer |

Moving off Cloudflare is covered in 16-operations.md.
