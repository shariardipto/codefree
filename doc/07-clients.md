# 07 Clients

All clients share packages/sdk, sync, crypto, adapters and agent.

## Website (Phase 5; ADR-040; `apps/web/src/site.ts`)

The website is a product page, a download portal and the account's dashboard. It runs no AI.

- **Public pages** are static HTML the web build writes (`src/site.ts`, through `vite.config.ts`): the landing page at `/` (what Codefree is, the five steps, where it runs, Sign in and Sign up), `/download/` (the desktop app, the CLI's install commands, the editor extension) and a setup page per client under `/setup/<client>/` (desktop, cli, vscode, agents, mcp, editors). No script; the web CSP as for every page. The Worker never runs for them (09-hosting).
- **The app** is `app.html`, the dashboard (below). The build copies it to each of its routes (`<route>.html`, `src/site.ts` `APP_ROUTES`), so a visit or a reload is a static file too; the Docker server falls back to `app.html` for any page that isn't a file. Sign in and Sign up (`/signin`) are the same Google or GitHub sign-in; it comes back to `/dashboard`.
- **The chat** (the former Playground) is the desktop app's alone: the app registers it only inside the desktop (`desktopBridge()`).

## Dashboard (apps/web; Phase 5)

The signed-in part of the website, and the same screens in the desktop app. It manages the account; it runs no AI (ADR-040). Sign in is all it takes: no vault, passphrase or unlock (ADR-041).

**How it's built** (apps/web):

- React, TanStack Router and Query, and Tailwind, built by Vite (`--configLoader runner`). No runtime style injection, and text never goes in as HTML, so the CSP holds (10-security, web app CSP: `connect-src 'self'` only).
- **The gate:** loading, signed out (Sign in), then the pages. `/device` and `/connect/vscode` need a session only.
- **Data** (`src/app/state.tsx`, `src/lib/settings.ts`): `/api/v1/bootstrap` once on load for the account; the settings document (`GET /api/v1/settings`, the keys' hints only) on load and on focus at most every 10 minutes (ADR-042); usage (`GET /api/v1/usage`). A change sends any key first (`PUT /api/v1/keys/<connection>`), then the document with the version it read, re-applying after a 412. The page never receives a key's value.
- **Sign-out** drops the account's data from the page; the browser keeps only the catalog's cache.
- **Tests:** Playwright drives every page under the production CSP, with an axe check on each (WCAG 2.2 AA; no serious or critical findings), and checks that no API answer the page got carries a key.

| Page | Contents |
| --- | --- |
| Sign in (`/signin`) | Google and GitHub; Sign up is the same. Comes back to `/dashboard` |
| Dashboard | The steps (provider, key, model, use) and what's done; providers connected, the model in use, the last week's tokens |
| Providers | Your connections: the key's last four characters, Turn off or on, Replace key, Disconnect, the nightly check's notice. The signed catalog with search and a free-tier filter, Connect with a key ("Get a key" link), and any OpenAI-compatible address. Until a signed catalog is there (none published yet, or one that can't be checked), the registry's providers built into the app stand in, without model lists, and Connect asks for the model |
| Models | The free models your enabled providers offer (the catalog's, or the ones named when connecting), each marked Free model or Free plan by the free list, with a free plan's billing note; paid models, and those a provider answered "needs a paid plan" for, stay hidden (ADR-045). Without the catalog no model shows, since none is known to be free. Use picks one: the connection's chosen model and the default profile's only model, as `codefree models use` does |
| Usage | Totals for 7, 30 or 90 days, from the devices' daily uploads (ADR-043, ADR-051): requests and success rate, tokens, requests and tokens per day, by provider, model and tool with average latency and first token; what's left: balances providers report, and free-tier allowances from the catalog. In the desktop app, this computer's analytics and request log come first |
| Profiles | Your profiles (`codefree/<name>`), pinned or auto; add or remove |
| Tools (`/tools`) | The CLI's install command per OS, a `codefree setup <tool>` command per tool with a link to its page (`/tool?id=<id>`), and in the desktop app the Agents panel |
| Devices | List with last-seen time, revoke. Approve CLI codes (`/device`) and IDE connect (`/connect/vscode`) |
| Settings | Linked sign-ins, theme, language, delete the account (type the email) |
| Chat (desktop only) | See Desktop |
| Privacy, Terms | Public pages (Google requires them) |

- **Ctrl+K** (Cmd+K) opens a palette, a native `<dialog>`, to jump to a page or sign out.

## CLI (apps/cli, `codefree`)

One binary per OS, for x64 and arm64.

| Command | Phase |
| --- | --- |
| `login`, `logout`, `whoami` (no unlock: ADR-041) | 1 |
| `providers add\|list\|test\|enable\|disable\|remove`, `models [list]\|use <model>`, `profiles` | 1, 5 |
| `chat` (one-shot or interactive) | 1 |
| `setup <tool>`, `launch <tool>` | 1 |
| `gateway start\|stop\|status` | 1 |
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
- **Secrets:** the session token, the local master key and the gateway admin token go in the OS keychain (macOS `security`, Linux `secret-tool`). Otherwise they go in a 0600 `secrets.json`, which is the case on Windows for now. `doctor` says which.
- **Settings and keys:** the cached settings document, and the keys sealed under the machine's local master key, signed in or not (06-crypto.md). The connection, credential, profile and alias tables are rebuilt from them. A credential row keeps the sealed key, so a key is decrypted only in memory, for one call.
- **Login:** the device grant. The CLI prints the code, opens the browser, and polls at the server's interval. A different account on the same install starts fresh. After local mode, login adds this machine's settings and keys to the account (05-accounts-sync.md), and `--prefer local|server` settles same-named ones.
- **Keys:** a hidden prompt or `--key-stdin`. Never in argv.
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
- **Providers, models and usage** (Phase 5; `src/settings.ts`): "Codefree: Connect a provider" (the registry's providers, or another address, on the internet or on this computer, then the key), "Codefree: Pick a model" and "Codefree: Show usage". They run the CLI the agent uses (`providers add --key-stdin`, `models`, `models use`, `usage`), so what's connected here is what the agent uses; the key goes to the CLI on stdin, never in arguments. No passphrase.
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
- **The account API** goes through `codefree bridge --stdio` (`apps/cli/src/commands/bridge.ts`, `apps/desktop/src/bridge.ts`), one process for the app's life. The CLI adds its session, so neither the page nor the app's process holds a token. It reaches only `/api/v1/*` on the CLI's server, and answers 401 without a request when the CLI is signed out. The page's `If-Match` and `If-None-Match` pass through when they hold a settings version, and the `ETag` comes back; every other request header is dropped. After the app changes the settings or a key, the CLI reads them and a running gateway reloads.
- **The catalog** comes from the CLI too: `/catalog/v1/catalog.json` and `.sig` on the app's origin answer with the signed copy the CLI keeps (bridge `{"kind":"catalog"}`; refreshed at most daily), and the page checks its signature itself, as on the website. With no good copy the address is a 404, and the page offers the built-in providers.
- **Sign-in** reuses the CLI's (05-accounts-sync): "Sign in with the CLI" runs `codefree login`, shows its code, and opens the approval page in the user's browser. The page asks the app every 1.5 s (a local check, never the server) and reloads once the CLI holds a session. Signing the CLI out signs the app out.
- **What a CLI session can't do:** read the account summary, delete the account or revoke devices. Settings and Devices say so and point to the website. Everything else on the dashboard works in the app: providers and keys, models, usage, profiles (the same screens, through the CLI's session).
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
- **Provider page:** the probe's result and date (or that it hasn't run, or that it's a local server or a user's own address), the API address, the key link, the free tier, its data policy and terms, the catalog's models, and `codefree providers add <id>`.
- **Tool page:** what `codefree setup` changes in which file, or the fields it prints for a manual tool, and what `launch` runs.
- **MCP page:** the command, source, license, the settings it reads, and the `codefree mcp add --from` line.
- **Every page** links to its manifest on GitHub and to the issue forms (`.github/ISSUE_TEMPLATE`: add a provider, a tool or an MCP server, or report a broken entry, which the page fills in). The index links the guide, `registry/CONTRIBUTING.md`; `.github/pull_request_template.md` asks for the registry's checks.
- **Rules:** every value is escaped; no inline script or style, so the web CSP applies as it is (Trusted Types included); the same accessibility checks as the app.

## UX rules

1. A first answer within 2 minutes of sign-up.
2. Show the route (`X-Codefree-Route`) in the CLI and IDE.
3. Show data-policy badges, and free-tier limits with the date they were checked. Show a key only by its last four characters.
4. Use the same words in every client: Providers → Keys → Profiles → Tools → Devices.
5. A Ctrl+K palette on the web, and consistent CLI verbs.
6. Errors say what to do. Example: "Sync paused until 00:00 UTC (daily limit). Your changes are saved."
7. WCAG 2.2 AA, light and dark themes, i18n with English first, then Bangla.

## Design system (ADR-052; packages/ui)

One look for the website, the desktop app, the VS Code panel and the terminal dashboard. `packages/ui` holds:

- **Tokens** (`styles.css`): color, type, spacing, radius, shadow and motion. Light and dark follow the system, or the page's `.light` / `.dark` class.
- **Fonts:** Inter and JetBrains Mono, bundled under the SIL Open Font License (`packages/ui/fonts`). They are served from the page's own origin (`font-src 'self'`).
- **Components:** app shell, page header, command palette (Ctrl+K), button, icon button, input, select, switch, tabs, sortable table, list, card, badge, dialog, popover, tooltip, toast, empty state, and bar, line and sparkline charts. Every one works from the keyboard.

`/gallery` shows every component; the browser tests check it with axe in both modes.

## Desktop tray and the local API key (ADR-050)

- **The tray** shows today's numbers on this computer, refreshed every 10 seconds through the bundled CLI with no server request: requests and tokens, the success rate and the last model used. Signed in, it also offers "Copy the API key for apps" and "New API key for apps".
- **The local API key for apps** is one gateway key kept sealed on the device, so it can be shown again (`codefree apikey`, or the tray's copy). `codefree apikey --rotate` or "New API key for apps" replaces it, and the old one stops working at once.

## Keys (ADR-046, ADR-047, ADR-050)

One key per connection. A second key for a provider is a second connection, and the gateway rotates between them.

- **Health:** each key's last server model list, with its time, or the reason it failed. "Check all" lists every key again, one request per key, so it runs on request only. `codefree keys test` lists models from this computer, straight from the provider.
- **Monthly caps** per key, in requests and tokens (`caps` on the connection). Each device counts its own requests, from its usage log. Past a cap, the gateway leaves that key out until the month ends.
- **Import:** env lines (`GROQ_API_KEY=…`) or JSON, on the website (paste) and in the CLI (`codefree keys import <file>`). `parseKeyFile` in `packages/sync` reads them. Each key becomes a connection, and the settings write that adds it lists its free models on the server.
- **Export:** `codefree keys export <file> --yes` writes every key in plain text, readable by the user only, to that file and nowhere else, after a warning. The website never receives keys, so it can't export them.
- **The local API key for apps:** `codefree apikey` and the desktop app's "API key for apps" panel (show, copy, new key).
- **CLI:** `codefree keys add|list|test|import|export|cap`.

## Models page (ADR-048, ADR-050)

- **Free models table** (`apps/web/src/pages/models-table.tsx`). It shows every free model of each enabled key: size class, free kind, context, tools, vision, availability, health and the free limits. It has search, provider and size filters, sorting, and a page per model (`/model?id=<connection>/<model>`).
- **Availability** comes from the server's model list for that key: Available, Not listed, or Not checked, with the time of the list.
- **Health** is healthy, untested, resting until a time (with the reason), failing, or off.
  - In the desktop app it's live: the CLI's `models health` reads the gateway's routing state, which is saved every minute.
  - On the website it's the devices' daily totals, "measured on your devices".
- **Test** (desktop app, and `codefree models test <model>` in the CLI) sends one short request from the device, which uses a little free quota.
- **Strategy:** Auto ranks within each size class by balanced, quality, speed or reliability, or by the user's own weights (`routing.strategy`; `codefree models strategy`).
- **Fallback chains** are pinned profiles, which can be created, reordered and renamed (`codefree profiles rename`).
- **The month's free-token budget** adds up published monthly quotas, and daily quotas times 30. A provider-wide quota counts once per key, and the page says how many models publish no quota.

## Playground (ADR-050)

- **Desktop app:** the Chat page is a playground.
  - **Model picker:** `codefree/coding` (your mode), chains, or a single model.
  - **Settings:** system prompt, temperature, top-p, max tokens, stop sequences, seed, JSON mode, and tools on or off (an example clock tool).
  - **Attachments:** images are downscaled in the app to 1024 px; text files up to 200 KB are inlined in a fenced block.
  - **Replies** stream, each showing the model that answered (the gateway's route header, which the app forwards), its time and its tokens.
  - A request the gateway refuses (for example, an image for a model not known to read images) puts the message back in the draft.
  - The settings and the history stay on the device.
- **VS Code:** "Codefree: Ask a model" picks a model, sends one prompt through the CLI, and shows the answer with its route, time and tokens. `codefree chat --json` now reports the latency and tokens, and takes `--system`, `--temperature` and `--max-tokens`.
- **Markdown:** a code fence's info string may be anything (` ```notes.md `), and the parser consumes at least one line on every pass, so no reply can hang the page.

## Agents in one click (ADR-050)

- **Tools:** 22 in `registry/tools/`.
  - Four have config files that setup merges into: Claude Code (JSON), Codex (TOML), Continue and Aider (YAML).
  - The rest keep their settings themselves (`kind: manual`), so setup prints the values to paste: Cline, Cursor, Roo Code, Kilo Code, Zed, Goose, JetBrains AI Assistant, Open WebUI, LibreChat, Jan, Chatbox, Cherry Studio, Msty, Qwen Code, Crush, avante.nvim, gptel and Void.
  - A manifest may list `detect.paths` (`~` for the home folder), the places that show the tool is installed.
- **CLI:**
  - `codefree setup <tool>` backs up the config, merges Codefree into it, and records what it did in the local meta `setup_history`.
  - `--dry-run` shows the diff and writes nothing.
  - `--undo` puts the backup back (and deletes it), or removes a file setup created, and revokes the tool's tokens.
  - `setup --status` lists each tool as installed (its config folder or a detect path exists), not found, or unknown, and as connected (set up and not undone).
- **Desktop app:** the Tools page starts with "Agents on this computer": each tool with its status, Connect, and Undo once connected. These go through the bridge (`agents`, `connectAgent`, `undoAgent`), which needs a session.
- **Website:** each tool has a page at `/tool?id=<id>`: the setup, dry-run and undo commands, and the file setup changes or the values it prints.

## Analytics and request log (ADR-050, ADR-051)

- **The log** is `usage_log` on each device (migration 0009), kept 90 days: the gateway removes older rows on its first request and then once a day.
  - **Each row is one call to a provider:** time, tool, the model asked for, provider, model, tokens, latency, time to first token, and the failure kind with the provider's error (cleaned, 300 characters).
  - **A request's last row** also holds the route taken (`provider/model; fallbacks=...`) and the status sent back. When every route fails, every attempt is logged, and the last one carries the error status.
  - **Prompt text:** off by default. Turned on, on that device only, the last row keeps the last user message (2,000 characters). Turning it off removes the prompts kept so far. The setting is the local meta `log_prompts`, never synced.
- **Analytics** come from that log, over 24 hours (by hour) or 7, 30 or 90 days (by day):
  - calls, success rate, tokens in and out, latency p50 and p95, and time to first token p50 and p95;
  - grouped by provider, model or tool;
  - a request that fell back counts once for each provider it tried.
- **CLI:**
  - `codefree stats [--range 24h|7d|30d|90d] [--by provider|model|tool]`
  - `codefree logs [--range] [--provider] [--model] [--tool] [--ok|--errors] [--limit]`
  - `codefree logs prompts on|off`
- **Desktop app:** the Usage page starts with "This computer" and "Request log", read through the bridge (`analytics`, `logs`, `logPrompts`). They have a range, a grouping, charts of calls and tokens, filters by provider, tool and result, and the switch that keeps prompts.
- **Website:** the daily totals only, since nothing per request leaves a device. It shows success rate, requests and tokens per day, and a By provider table whose latency is averaged from its models weighted by requests. Percentiles exist only on the device.
