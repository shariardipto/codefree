# 07 Clients

All clients share packages/sdk, sync, crypto, adapters and agent.

## Website (Phase 5; ADR-040; `apps/web/src/site.ts`)

The website is a product page, a download portal and the account's dashboard. It runs no AI.

- **Public pages** are static HTML the web build writes (`src/site.ts`, through `vite.config.ts`): the landing page at `/` (what Codefree is, the five steps, where it runs, Sign in and Sign up), `/download/` (the desktop app, the CLI's install commands, the editor extension) and a setup page per client under `/setup/<client>/` (desktop, cli, vscode, agents, mcp, editors). No script; the web CSP as for every page. The Worker never runs for them (09-hosting).
- **The app** is `app.html`, the dashboard (below). The build copies it to each of its routes (`<route>.html`, `src/site.ts` `APP_ROUTES`), so a visit or a reload is a static file too; the Docker server falls back to `app.html` for any page that isn't a file. Sign in and Sign up (`/signin`) are the same Google or GitHub sign-in; it comes back to `/dashboard`.
- **The chat** (the former Playground) is the desktop app's alone: the app registers it only inside the desktop (`desktopBridge()`).

## Web app (apps/web)

The web app is the account hub (since Phase 5, the website's dashboard: no Playground, ADR-040). The API Worker serves its static files from the same origin. Users must sign in and unlock.

**How it's built** (apps/web):

- React, TanStack Router and Query, and Tailwind, built by Vite (`--configLoader runner`, so the config can import workspace packages). No runtime style injection, and text never goes in as HTML, so the CSP holds.
- **The gate:** loading, then signed out (Sign in), no vault (Vault setup), locked (Unlock), then ready (the pages).
- **Bootstrap:** one call on load (`?since=` the browser's last revision), for the account, the vault state and the first page of changes. Sync uses that page for its first pull when it's under a minute old, so a page load costs one counted request (R9).
- **The vault key:** a non-extractable CryptoKey kept in IndexedDB (`meta.vault_key`, bound to the user and key version) until Lock. Raw bytes are wiped as soon as the key is imported.
- **Vault setup** uploads the wraps only after the recovery key is downloaded or its last group typed back.
- **Strength check:** zxcvbn-ts, loaded on the setup page only. Scores are capped at 1 when the passphrase contains the user's email or name.
- **Sign-out:** clears every IndexedDB store.
- **Items:** the same formats as the CLI (`packages/sync/src/items.ts`). They're decrypted in memory to render pages and written as pending records.
- **Pages:**
  - Providers lists the signed catalog from this origin (no mirror, because of the CSP). A connection made here gets the catalog's model facts. Test calls the provider from the browser only when the catalog marks it browser-enabled; otherwise the page says to use `codefree providers test`.
  - Profiles reorder with Up and Down buttons, so the keyboard works.
  - `/device` and `/connect/vscode` need a session, not the vault. `/connect/vscode?state=&challenge=[&editor=vscode-insiders]` calls `POST /api/v1/connect/start` and shows the code with an "Open the editor" link to `vscode://codefree.codefree/connect?code=&state=` (the P2 extension's id). The browser asks before opening it.
  - Settings has the passphrase change and a new recovery key (both unwrap with the current passphrase and upload new wraps), Lock, the theme (system, light or dark), and account deletion (type the email). English is the only language so far. **Rotate vault key** asks for the passphrase and shows the new recovery key (doc/06, change and recovery).
  - Privacy and Terms are public and describe what the code does. The maintainer reviews the wording.
  - **Ctrl+K** (Cmd+K) opens a palette, a native `<dialog>`, to jump to a page or to sync, lock or sign out.
- **Tests:** Playwright drives every page under the production CSP, with an axe check on each (WCAG 2.2 AA; no serious or critical findings).
- **Sync:** `IndexedDbSyncStore` plus `HttpSyncTransport` with the session cookie. It pulls on load, on focus at most once every 5 min, and when the browser comes back online, and pushes the outbox after a 2 s pause. A banner shows when the browser is offline or sync is paused, and says the changes are saved.

| Page | Contents |
| --- | --- |
| Sign in | Google and GitHub buttons. Links to Privacy and Terms |
| Vault | Create a passphrase and save the recovery key, or unlock |
| Providers | Catalog search with filters: free or paid, local, protocol, capability, data policy, works in browser. Each card shows limits, pricing, "Get a key" and Connect. The user's own connections show health and a Test button |
| Keys | Credentials shown as hints. Add, rotate, delete |
| Profiles | Ordered models (drag to reorder), pinned or auto, strategy, filters |
| Playground | See below |
| Setup | CLI install command per OS. A `codefree setup <tool>` command for each tool, with a copy button. VS Code links |
| Devices | List with last-seen time, revoke. Approve CLI codes (`/device`) and IDE connect (`/connect/vscode`) |
| Settings | Linked providers, passphrase, recovery key, lock, rotate vault key, theme, language, delete account |
| Privacy, Terms | Static pages (Google requires them) |

### Playground

- **MVP:**
  - Only connections with `browser.cors: true`.
  - System prompt and multi-turn messages. Temperature, top-p, max tokens, stop sequences.
  - Streaming with Markdown and code highlighting, and a Stop button.
  - Token counts, time to first token, total time.
  - Copy as curl, JavaScript or Python.
  - History in IndexedDB only.
- **P2:** image attachments (see How it's built).
- **P3:**
  - Side-by-side compare (`src/pages/playground-compare.tsx`): Chat or Compare at the top. One prompt goes to two or three models at once, each lane with its own connection, model, answer and stats; follow-ups go to every lane. The system prompt and parameters are shared. Text only: images stay in Chat. A compare is one history entry (`SavedChat.compare`, every lane), encrypted like a chat.
  - Routing through the local gateway after pairing (04-gateway, Pairing): the page shows a code, the user types it into `codefree gateway pair`, and the page gets a token that works only from its origin. A paired gateway is one more entry in the Connection list, "Local gateway (every connection)", with the gateway's model names (profiles such as `codefree/coding`), so providers that block browsers work too.
  - **Local Network Access (answers Q10):** Chrome and Edge ask before a public page reaches 127.0.0.1. Without the user's yes, the request is stopped in the browser and never reaches the gateway; with it, pairing and chat work. Checked in Edge 158 (`apps/web/test/gateway.test.ts` makes the page's address public with `--ip-address-space-overrides`). Current browsers send no private-network preflight. The Playground reads the permission: when it's denied, it says to allow local network access in the site's settings.
- **How a request runs:**
  1. Decrypt the credential in memory.
  2. Build the call with `packages/adapters`.
  3. Send it directly to the provider's host.
  4. Through the gateway instead: OpenAI Chat to `http://127.0.0.1:<port>/v1` with the page's token, which is kept in this browser encrypted with the vault key and never synced (`src/lib/gateway.ts`). The gateway calls the provider from the user's computer (R1).
- **Provider blocks browser calls:** show "Use it through the CLI" with a link to Setup.
- **How it's built** (`apps/web/src/pages/playground.tsx`, `src/lib/playground.ts`):
  - The endpoint comes from the catalog entry, with the browser's extra headers (Anthropic's) and the quirks.
  - Answers render through `src/lib/markdown.tsx`. It builds React elements only, shows raw HTML as text, links http(s) only and draws no images. Code fences get a small highlighter. An unclosed fence mid-stream renders as code.
  - Reasoning shows under "Thinking". Stats: time to first token, total time, and input and output tokens when the provider reports them.
  - Copy as curl, JavaScript or Python puts `CODEFREE_API_KEY` from the environment where the key goes, never the key itself.
  - Images: pick (Attach image), paste or drop PNG, JPEG, WebP or GIF, up to 4 at a time and 5 MB each. They go only to a model whose connection marks it `vision` (the catalog's fact); for any other model the page refuses them and says why. They're sent as base64 image parts before the text, shown as `data:` thumbnails, and saved with the chat in the encrypted history.
  - History: each chat is one IndexedDB `playground_history` row, encrypted with the vault key (kind `playground_chat`). It isn't synced, and sign-out clears it.
  - The browser test replays the recorded streams in `packages/canonical/test/fixtures`, one per protocol (Gate B check 3).
- **Offline:**
  - Encrypted items stay in IndexedDB, and a "Sync paused" banner shows.
  - Edits go to the outbox.
  - The Playground keeps working.

## CLI (apps/cli, `codefree`)

One binary per OS, for x64 and arm64.

| Command | Phase |
| --- | --- |
| `login`, `logout`, `whoami` (`unlock` and `lock` went with the vault in Phase 5) | 1 |
| `providers add\|list\|test\|enable\|disable\|remove`, `models [list]\|use <model>`, `profiles` | 1, 5 |
| `chat` (one-shot or interactive) | 1 |
| `setup <tool>`, `launch <tool>` | 1 |
| `gateway start\|stop\|status` | 1 |
| `gateway pair [--code <code>]` | 3 |
| `bridge --stdio` (for the desktop app) | 3 |
| `tokens list\|revoke`, `sync`, `doctor`, `usage`, `catalog` | 1 |
| `code`, `run "<task>" --json`, `serve --stdio` | 2 |
| `mcp list\|add\|approve\|remove\|token` | 2 |
| `registry add <file>\|list\|remove <id>`: provider, tool and MCP server manifests added on this device (04-gateway, Plugins) | 4 |
| `acp` | 3 |

**Conventions:**

- `--json` on every command.
- Exit codes: 0 ok, 1 error, 2 usage, 3 auth required, 4 quota or sync paused.
- **Settings (Phase 5; ADR-042):** `login` is the browser step only; the account's settings document and keys come down at once (`apps/cli/src/settings-sync.ts`). `providers`, `models`, `profiles`, `mcp`, `setup`, `launch` and `chat` read the settings first if the last read is over 10 minutes old (offline, they use the copy here); agent commands don't. Changes write the document with the version read and re-apply on a conflict; keys go to `/api/v1/keys` first. Signed in, a change needs the account: with the API down it says it couldn't reach it and changes nothing. `sync` reads now. **Usage (ADR-043):** once a day (on one of those commands, or a running `gateway start` on its first request of the day) the CLI uploads its totals per day, provider and model since its last upload, re-sending that last day (`apps/cli/src/usage-upload.ts`), and any balances its providers report; with neither it sends nothing. `codefree usage` shows the totals here and what's left: a provider's balance (OpenRouter, DeepSeek; read with the user's key, straight from the provider), or today's free-tier requests and tokens from the catalog. `models use <model>` picks the model: the connection's chosen model and the default profile's only model, so `chat`, `setup` and the tools use it. The models a provider offers come from the catalog; the ones discovered on this machine are kept here (`models:<connection>`), and a custom endpoint names its models in the document.
- No prompts when `CI=true`.
- `--server <url>` points at a self-hosted API.
- The API address comes from discovery (09-hosting.md): `--server`, then `CODEFREE_SERVER`, then the server this install signed in to, then `ops/endpoints.json` (cached for a day), then the built-in default.

**How the CLI keeps things** (apps/cli):

- **Config folder:** `%APPDATA%\codefree`, `~/Library/Application Support/codefree` or `$XDG_CONFIG_HOME/codefree` (override with `CODEFREE_HOME`). It holds the SQLite file (bun:sqlite, WAL).
- **Secrets:** the session token, vault key, local master key and gateway admin token go in the OS keychain (macOS `security`, Linux `secret-tool`). Otherwise they go in a 0600 `secrets.json`, which is the case on Windows for now. `doctor` says which.
- **Items:** every connection, credential, profile and alias is an encrypted sync item. The key is the vault key when signed in, or the local master key in local mode (`keySource` on the credential row). The readable tables are rebuilt from items whenever the vault is unlocked. A credential row keeps its item's ciphertext, so a key is decrypted only in memory, for one call.
- **Login:** the device grant. The CLI prints the code, opens the browser, and polls at the server's interval. A different account on the same install starts sync fresh. After local mode, login merges this machine's items (05-accounts-sync.md): `--merge` uploads without asking, and `--prefer local|server` settles conflicts.
- **Passphrases:** a hidden prompt, `--passphrase-stdin`, or `CODEFREE_PASSPHRASE` in CI. Never in argv.
- **Embedding models:** `providers add <id> --embedding <model>` adds a model as an embedding model, for `/v1/embeddings`. The catalog marks the ones it knows.
- **New models:** take their facts from the signed catalog. A model it doesn't know is assumed to have 128k context and tool calling, and is marked as assumed (`models` shows which). `catalog [--refresh]` shows which catalog this machine trusts. With `--refresh` it fetches one now and updates assumed models it now knows. `doctor` checks the catalog too.

**Agent commands** (apps/cli/src/commands/agent.ts):

- **Where they run:** in `--cwd`, or the folder the command runs in. `--model` names the model; otherwise the `coding` profile is used, or the first profile. `--mode ask|auto|plan` (default `ask`).
- **Model calls:** to the local gateway inside the same process, with a tool token that exists only for that run. No gateway server is needed.
- **`code [task]`:** interactive. It runs tasks one after another in one session. Before each edit it shows the diff, and before each command it shows the command, then asks yes, always for this session, or no. At the end it offers Undo all.
- **`run "<task>"`:** headless. It never asks: `--allow-edits` allows edits, and `--allow-commands safe|all` allows safe-rated commands or all commands. Everything else is denied.
  - With `--json`, it writes one JSON object per line: a `session` line, then every AgentEvent, with an `answer` line after each permission.
  - Exit codes: 0 when the task completes, 4 when it stops on a rate limit or quota, otherwise 1.
- **`serve --stdio`:** JSON-RPC 2.0, one message per line (`packages/agent/src/rpc.ts`).
  - The methods are the AgentEngine methods by name, with named params (`changes`, `keepFiles` and `undoFiles` included). The CLI adds `complete({model, prompt, suffix?, maxTokens?, stop?}) → {text, model, route}`, which fills in the middle through its gateway; `RpcEngine.call` reaches it.
  - While `prompt` runs, each event arrives as an `event` notification. The reply follows the `done` event.
  - AgentError comes back as error -32000, with its code in `data.code`.
  - `RpcEngine` is the client side, for editors.
- **Sessions:** kept in `agent_session` and `agent_event`. A later run can list and read them, but it can't continue them or undo their changes: the undo journal lives in memory.

**AgentEngine** is an interface covering sessions, prompts, the event stream and permission requests. Codefree implements it itself (P2), with the local gateway as its only provider.

- **Types:** `packages/agent/src/types.ts`.
- **Events:** user, text, tool_call, permission, tool_result, file_changed, usage, and done. Every prompt ends with exactly one `done`: completed, cancelled, failed or max_turns.
- **Tools:** read_file, list_files, search, edit_file (replace text that appears exactly once), write_file and run_command.
- **Modes:**
  - `ask`: every edit and every command that isn't safe asks first. `allow_session` stops the asking for that kind.
  - `auto`: edits apply without asking. Commands rated `ask` still ask, and `never` commands are refused.
  - `plan`: no edits or commands.
- **Undo all** puts back every file as it was before the session first touched it. Files the session created are removed.
- **Review:** `changes` lists the files that still differ from before, with their text from before. `keepFiles` accepts files, so undo leaves them alone; `undoFiles` puts back just those files. Undo and keep wait until no prompt is running.
- **Model calls** go only to the local gateway (`gatewayModel` in `packages/agent/src/model.ts`): OpenAI Chat with tools, a local tool token, and loopback addresses only.
  - If the gateway has no route with tool calling for the model, the session switches to text actions. The system prompt describes the tools, and calls to them are recovered from the model's text (`recoverToolCalls`, declared tools only).
  - Plan mode offers only the read tools.
- **Limits:** 50 model calls per prompt, then done (max_turns). The history has a budget of 200,000 characters. Past it, the oldest tool outputs are trimmed first, and the latest two are kept.
- **Cancel** stops the model call and any running command (the whole process tree), answers an open permission, and ends with done (cancelled).
- **The contract suite** (`@codefree/agent/testing`) pins all of this. Every engine and bridge must pass it (Gate C3).

## VS Code (apps/vscode, P2)

- **Features:**
  - the panel, PKCE sign-in and SecretStorage
  - diffs with accept, reject and undo
  - "Ask about this" and "Fix with…"
  - safety checks: never send secret files (`isSecretFile`), and rate each command's risk (`commandRisk`)
- **Engine:** the shared engine through `codefree serve --stdio`.
  - Download the CLI on first run if it's missing.
  - Keep text-action as a fallback for models without tool calling.
- **Modes:** Ask before edits (default), Edit automatically, Plan.
  - Every run ends with a diff review and "Undo all".
  - Risky commands always ask first.
- **Distribution:** one VSIX per release, at the CLI's version, attached to the GitHub release and published to the Marketplace and Open VSX (09-hosting, release.yml).

**How it's built** (apps/vscode):

- **Layout:** `src/extension.ts` is the only file that imports `vscode`. The rest runs in Node and has its own tests: `connect.ts`, `cli.ts`, `panel.ts` and `server.ts`.
- **Build:** `scripts/build.mjs` (esbuild) writes `dist/`: `extension.cjs`, `media/`, and `package.json` from `manifest.json`. The manifest's id is `codefree.codefree`; the workspace package keeps the name `@codefree/vscode`. To debug, run VS Code with `--extensionDevelopmentPath=apps/vscode/dist`.
- **Sign-in** (`connect.ts`):
  - "Codefree: Sign in" makes a state and a PKCE verifier and opens `/connect/vscode` (with `editor=` when the editor isn't `vscode`).
  - The URI handler takes `/connect?code=&state=`. It finishes only the sign-in this editor started, within 10 minutes. "Enter the sign-in code" finishes with a pasted code.
  - The session goes in SecretStorage. The account comes from `/api/v1/bootstrap`. A session the server no longer knows is forgotten.
  - The session isn't shared with the local CLI yet (F6 in 02-architecture).
- **Server:** the `codefree.server` setting (https, or http on loopback), else the discovery file, else the built-in default (R10).
- **CLI** (`cli.ts`):
  - It uses the `codefree.cliPath` setting, else `codefree` on PATH (`.exe` or an npm `.cmd` on Windows), else a copy downloaded earlier.
  - If there's none, it asks before downloading the release asset for this machine (musl builds on musl Linux), the same version as the extension. The download is checked against the release's `SHA256SUMS`, and a mismatch installs nothing.
  - "Start the agent" runs `codefree serve --stdio` in the first workspace folder, with an `RpcEngine` on its pipes. Untrusted and virtual workspaces aren't supported.
- **Panel:** a webview view in the activity bar. Its CSP is in 10-security, and it acts only on messages `parsePanelMessage` accepts.
  - It shows the account and, until the agent runs, the CLI and the engine.
  - Chat: a mode menu (Ask before edits, Edit automatically, Plan), the conversation, Send and Stop, and New session. Sending starts the agent if it isn't running. Text shows as plain text.
  - Permissions are cards with the diff or the command. Edits and safe commands offer "for this session"; a command that isn't rated safe offers only Run it or Deny, so it asks every time.
  - Review: after each run, the changed files are listed. Each opens a diff against its text from before (`codefree-original:` documents) and can be kept or undone; Keep all and Undo all (which confirms first) do the rest.
- **The agent** (`agent.ts`): `AgentController` runs one session at a time over the engine and keeps the review list. Gate C1.2 and C2 drive it against the real `serve --stdio`.
- **Inline completions** (`inline.ts`): off until `codefree.inlineCompletions.enabled` is on and `codefree.inlineCompletions.model` names a profile or model that fills in the middle.
  - At the cursor, up to 6,000 characters before it and 2,000 after go to `serve --stdio`'s `complete`, which calls the CLI's gateway (`/v1/completions`).
  - Typing is debounced (250 ms), and only the latest request's answer shows. The part of an answer that repeats the text after the cursor is dropped.
  - A secret file never gets a completion: nothing of it is sent (`isSecretFile`).
- **From the editor** (`prompts.ts`): "Ask about this" (editor context menu, with a selection) asks a question about the selection. "Fix with Codefree" is a quick fix on errors and warnings, with the lines around the problem. Neither sends a secret file (`isSecretFile`), and selections are cut at 20,000 characters.

## ACP editors (P3)

`codefree acp` speaks the Agent Client Protocol (version 1) on stdin and stdout, for Zed, JetBrains IDEs and Neovim. It bridges the same engine as `serve --stdio` (`serveAcp` in `packages/agent/src/acp.ts`).

- **Setup:** add a custom agent in the editor's ACP settings with the command `codefree acp`. In Zed that's an entry under `agent_servers` in settings; JetBrains IDEs with ACP support and Neovim's ACP plugins take the same command. It needs no account; models come from the CLI's providers and profiles.
- **Sessions:** `session/new` opens an engine session in the editor's folder (`cwd`). The three modes are ACP session modes (`ask`, `auto`, `plan`); `session/set_mode` switches, and a `current_mode_update` confirms it.
- **Prompts:** text blocks go as they are. An embedded file goes with its path, unless it holds secrets (`isSecretFile`): then a note goes instead. A linked file is named, and the agent reads it itself.
- **Updates:** answers are `agent_message_chunk`s. Each tool call is a `tool_call` (with its kind, a title and the file's location), then a `tool_call_update` when it's done or failed.
- **Permissions:** each one the engine asks for becomes `session/request_permission`, with the diff or the command. The options are allow once, allow for the session (edits and safe commands only, so a risky command asks every time) and deny. A cancelled request stops the run.
- **Cancel:** `session/cancel` stops the run; the prompt answers with `stopReason: cancelled`.
- **Not supported:** loading earlier sessions, images and audio in prompts, and the editor's file system and terminal (the agent uses the disk and its own shell).
- **Tests:** an editor fixture (`AcpTestClient` in `@codefree/agent/testing`) drives the bridge, and `codefree acp` fixes the Gate C sample repo through it. Checking the real editors is the maintainer's part of Gate D2.

## Desktop (apps/desktop, P3)

- **What it is:** an Electron app with the web UI and the CLI built in (`apps/desktop`).
- **The window** shows the built web UI's app (`app.html`, at `/` and every page that isn't a file; never the website's landing page) from `app://codefree`, served by the main process from the app's files (`src/protocol.ts`) with the web build's `_headers`, so it sends the same CSP as the web. Pages that aren't files get `index.html`; paths can't leave the web folder. `/api/v1/*` goes through the CLI (below); `POST /api/auth/sign-out` runs `codefree logout`; anything else under `/api` is a 404.
- **The CLI** runs as a sidecar (`src/sidecar.ts`): the binary in the app's `resources/bin`, else `codefree` on PATH (`CODEFREE_DESKTOP_CLI`, a JSON array, overrides it for development and tests; an installed app ignores it, and `CODEFREE_DESKTOP_USER_DATA`, so nothing in its environment can swap the CLI or move its profile). No shell, `CI=true` so it never prompts, killed after 30 s.
- **The account API** goes through `codefree bridge --stdio` (`apps/cli/src/commands/bridge.ts`, `apps/desktop/src/bridge.ts`), one process for the app's life. The CLI adds its session, so neither the page nor the app's process holds a token. It reaches only `/api/v1/*` on the CLI's server, and answers 401 without a request when the CLI is signed out. After the app pushes a change, the CLI pulls it and a running gateway reloads: the app and the CLI are one device, so no live ping comes (one pull per push, as a ping would cost).
- **Sign-in** reuses the CLI's (05-accounts-sync): "Sign in with the CLI" runs `codefree login`, shows its code, and opens the approval page in the user's browser. The page asks the app every 1.5 s (a local check, never the server) and reloads once the CLI holds a session. Signing the CLI out signs the app out.
- **What a CLI session can't do:** read the account summary, rotate the vault key, delete the account or revoke devices. Settings and Devices say so and point to the web app.
- **The preload** gives the page `window.codefreeDesktop.status()` (the app's and the CLI's versions, whether the CLI is signed in, and the gateway's state) and `signIn()`, nothing else.
- **Build and run:** `pnpm --filter @codefree/desktop build` (main, preload and the web UI into `dist/`), then `pnpm --filter @codefree/desktop exec electron .`.
- **Tray** (`src/tray.ts`): the gateway's status, Start or Stop (`codefree gateway start --background` and `stop`), Open Codefree, Open the chat (starts the gateway first), and Quit. Whether the gateway runs is checked on this computer every 10 s: it answers on its port (`CODEFREE_GATEWAY_PORT`, else 4141) with its own 401, or it doesn't. Closing the window leaves the app in the tray; a second start shows the first one's window.
- **The chat** (Phase 5; ADR-040; `apps/web/src/pages/chat.tsx`, only inside the desktop): it calls `/gateway/models` and `/gateway/chat/completions` on its own origin, and the main process forwards just those two (nothing else under `/gateway/`) to the local gateway with a token from the CLI's bridge (`{"kind":"gateway"}`: tool `desktop`, the gateway scope, one at a time). The page holds no provider key and no gateway token, and needs no access to the computer's network; no pairing. A refused token is replaced on the next request; a gateway that isn't running gets 503 with "Start it from the tray". The history stays on the computer (the app origin's local storage, the last 200 messages).
- **Packaging** (`electron-builder.yml`, `scripts/package.mjs`; doc/09, release.yml): an NSIS installer for Windows, a DMG per architecture for macOS, and an AppImage and a tarball for Linux, at the CLI's version, with that system's CLI in `resources/bin` and the signed catalog with the web UI. The packaged binary's Electron fuses are flipped: it can't run as Node, takes no `NODE_OPTIONS` or inspector flags, and loads only its own archive, checked for integrity (doc/10).
- **Smoke test:** `--smoke-test=<file>` starts hidden with a profile of its own, checks that the UI renders with the web CSP and the CLI answers, writes the result, and exits. `scripts/smoke.mjs` runs it on a packaged app and reads the fuses.
- **Signing:** Windows builds, the app and its installer, are signed through SignPath once it approves the project (doc/09, Windows signing); until then they ship unsigned and SmartScreen warns. macOS builds are ad-hoc signed, which Apple silicon needs, and not notarized: the first start needs right-click, Open.

## Registry site (`/registry/`, P4)

A public page for every provider, tool and MCP server in `registry/` (`apps/web/src/registry-site.ts`). The web build writes it into `dist/registry/`, so deploy.yml ships it with the web app as static files: the Worker never runs for it, and it adds no requests (09-hosting).

- **Index:** every entry by kind, with each provider's state, and how many passed the nightly probe in the shipped catalog. A filter shows once its script runs; without it, the whole list shows.
- **Provider page:** the probe's result and date (or that it hasn't run, or that it's a local server or a user's own address), the API address, the key link, the free tier, whether the Playground can call it directly (CORS), its data policy and terms, the catalog's models, and `codefree providers add <id>`.
- **Tool page:** what `codefree setup` changes in which file, or the fields it prints for a manual tool, and what `launch` runs.
- **MCP page:** the command, source, license, the settings it reads, and the `codefree mcp add --from` line.
- **Every page** links to its manifest on GitHub and to the issue forms (`.github/ISSUE_TEMPLATE`: add a provider, a tool or an MCP server, or report a broken entry, which the page fills in). The index links the guide, `registry/CONTRIBUTING.md`; `.github/pull_request_template.md` asks for the registry's checks.
- **Rules:** every value is escaped; no inline script or style, so the web CSP applies as it is (Trusted Types included); the same accessibility checks as the app.

## UX rules

1. A first answer within 2 minutes of sign-up.
2. Show the route (`X-Codefree-Route`) in the CLI and IDE.
3. Show data-policy badges, free-tier limits with the date they were checked, and "Encrypted on your device".
4. Use the same words in every client: Providers → Keys → Profiles → Tools → Devices.
5. A Ctrl+K palette on the web, and consistent CLI verbs.
6. Errors say what to do. Example: "Sync paused until 00:00 UTC (daily limit). Your changes are saved."
7. WCAG 2.2 AA, light and dark themes, i18n with English first, then Bangla.
