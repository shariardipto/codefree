# 17 Build plan

Do the tasks in order. Each lists what to read, what to make, and when it's done.

**How to use it:**

1. Find the next task in `STATUS.md`.
2. Read only that task's section here (`grep -A15 "### P0-03"`) and the docs it names.
3. When you finish, tick `[x]`, then update `STATUS.md`.

**Rules:**

- **Size:** one task is one change. Split anything bigger than about 400 changed lines into `a`/`b` subtasks here.
- **Review:** tasks marked **(review)** need the maintainer's review before merging.

## Phase 0: Foundations (gate: 11-roadmap.md, Gate A)

### P0-01 [x] Scaffold

- **Read:** 12-repo (layout, package rules, tests); 03-stack.
- **Make:**
  - root `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`
  - lint and format config, Vitest config
  - `LICENSE` (Apache-2.0)
  - `.github/workflows/ci.yml`
  - empty packages and apps, each with a README.md and an AGENTS.md from the template
- **Done:** `pnpm install && pnpm turbo lint typecheck test` passes in CI, and the Commands section of AGENTS.md is filled in.

### P0-02 [x] Gate A tests (failing)

- **Read:** 11-roadmap (Gate A).
- **Make:** `e2e/gate-a/*` covering each Gate A check. Mark them `todo` until their task lands.
- **Done:** the suite runs in CI and reports each check as pending.

### P0-03 [x] packages/shared

- **Read:** 08-data-api (error codes); 10-security (redaction); 09-hosting (discovery).
- **Make:**
  - error-code enum and typed errors
  - shared Zod primitives
  - the `endpoints.ts` default plus a discovery-file schema
  - `redaction.ts` (credential formats and labels, deep and cycle-safe) and `failures.ts` (the shared FailureKind list)
- **Done:** unit tests pass in Node and workerd.

### P0-04 [x] packages/platform

- **Read:** 12-repo (platform interfaces); 02-architecture (portability).
- **Make:**
  - the interfaces: Database, LiveHub, RateLimiter, Scheduler, Clock, Random
  - in-memory test implementations
  - stubs in `cloudflare/` and `node/`
- **Done:** typecheck passes and the in-memory implementations pass their contract tests.

### P0-05 [x] packages/canonical

- **Read:** 04-gateway (pipeline, canonical schema).
- **Make:**
  - canonical types
  - inbound and outbound translators for OpenAI Chat, OpenAI Responses and Anthropic Messages, including streaming events
- **Done:** a golden test passes for every format pair, covering tools, reasoning signatures, cache hints and usage.

### P0-06 [x] packages/adapters (base)

- **Read:** 04-gateway (adapter tiers); 13-engineering.
- **Make:**
  - the adapter interface
  - `ProviderError`, failure classification, and retry waits from headers, body fields and prose
  - adapters for openai-compat, anthropic and responses
  - the fixture recorder setup
- **Done:** contract tests pass against recorded fixtures, with no live calls.

### P0-07 [x] registry (schemas and 20 manifests)

- **Read:** 04-gateway (manifest, external agents).
- **Make:**
  - `registry/schema/provider.schema.json` and `tool.schema.json`
  - 20 provider manifests
  - a validation test
- **Done:** every manifest validates in CI.

### P0-08 [x] packages/gateway-core

- **Read:** 04-gateway (pipeline, profiles); 13-engineering (algorithm choices).
- **Make:**
  1. `health.ts`: fading outcomes, latency, usage windows, cooldowns by `FAILURE_POLICY`, and snapshots.
  2. `strategy.ts`: four features, strategy weights, Thompson sampling. `router.ts`: a pure `planRoute` (filters, gaps) and `runRoute` (attempts and failover).
  3. `tool-text.ts`: tool-call recovery and the streaming split.
- **Done:** the gateway-core tests pass (Gate A check 1).

### P0-09 [x] packages/crypto (review)

- **Read:** 06-crypto (all); 10-security (code rules).
- **Make:**
  - vault-key generation
  - Argon2id key derivation
  - wrap and unwrap, item encrypt and decrypt
  - recovery-key encoding
  - `test/vectors.json`
- **Done:** the vectors match in Chromium (Playwright), Bun and workerd (Gate A check 3).

### P0-10 [x] packages/db (server schema)

- **Read:** 08-data-api (server tables, D1 rules).
- **Make:** the Drizzle server schema, including the Better Auth tables (generated with its CLI), and the initial migration.
- **Done:** the migration applies to local D1 and to SQLite.

### P0-11 [x] apps/api spike (deployed 2026-11-29. Google sign-in verified live. GitHub retest pending (maintainer). Q4 moved to P1-03)

- **Read:** 02-architecture (portability); 05-accounts-sync (sign-in); 09-hosting (setup, wrangler); 15-open-questions (Q1, Q4); 14-decisions (ADR-021, the address).
- **Make:**
  - `createApp` with `entry.worker.ts` and `entry.node.ts`
  - Better Auth with google, github and the device plugin (settle Q2 and Q3)
  - `/api/v1/health`
  - a SyncHub DO that echoes and notifies
  - `deploy/wrangler.jsonc`, a Dockerfile and `compose.yaml`
  - a sign-in check page for the A5 demo (`apps/web/spike`, built to `apps/web/dist`)
  - one API test suite that runs in two vitest projects (workerd and Node)
- **Needs:** the maintainer's OAuth app credentials (the address is settled: ADR-021).
- **Done:**
  - Gate A checks 4 and 5 pass.
  - Q1–Q4 are answered and written into their docs.

### P0-12 [ ] Gate A

- **Done:** every Gate A check passes, and STATUS.md says Phase 1.

## Phase 1: MVP (gate: 11-roadmap.md, Gate B)

### P1-01 [x] Gate B tests and budget test (failing)

- **Read:** 11-roadmap (Gate B); 09-hosting (request budget).
- **Make:** `e2e/gate-b/*` and `apps/api/test/budget.workerd.test.ts`, both pending.
- **Done:** both run in CI as pending.

### P1-02 [x] packages/auth (review)

- **Read:** 05-accounts-sync (sign-in, sessions, scopes, connect); 13-engineering.
- **Make:**
  - opaque sessions with 60-day expiry and `updateAge`
  - scopes
  - device rows using `describeDevice`, with a cap of 10
  - device-grant endpoints
  - IDE connect (`connect_code`)
  - provider OAuth tokens: Codefree needs them only at sign-in. Set Better Auth's `account.encryptOAuthTokens` (today they're stored in plaintext in `account`), and test it
  - client IP for rate limits: trust `cf-connecting-ip` on Workers, and on Node only a header the operator names (today `x-forwarded-for` is trusted, so it can be spoofed, and without a proxy every client shares one bucket)
- **Done:** auth tests pass on both runtimes.

### P1-03 [x] apps/api account endpoints (review)

- **Read:** 08-data-api (API table, errors); 05-accounts-sync (quotas).
- **Make:**
  - endpoints: me, devices, bootstrap, vault (get, put, reset)
  - quotas, the rate limiter (answer Q4 first), the audit log and `blocked_at`
  - the daily housekeeping cron: a `scheduled()` handler, and the trigger in deploy/wrangler.jsonc (left out until then)
- **Done:** API tests pass on both runtimes.

### P1-04 [x] packages/sync (review)

- **Read:** 05-accounts-sync (sync); 06-crypto (formats).
- **Make:**
  - **Server:** pull and push, the conflict rule, tombstones, and the counter batch.
  - **Client engine:** outbox, backoff, the restore re-push, and live-socket handling.
  - **SyncHub:** notify, using hibernation.
- **Done:** sync tests pass on both runtimes, plus a two-client conflict test.

### P1-05 [x] packages/db client schema

- **Read:** 08-data-api (client tables).
- **Make:** the client schema and migrations (bun:sqlite), plus a matching IndexedDB store for the web app.
- **Done:** migrations apply, and the store passes CRUD tests.

### P1-06 [x] Gateway server (review: auth, CORS, Host)

- **Read:** 04-gateway (endpoints, pipeline, custom endpoints); 10-security (local gateway); 13-engineering.
- **Make:**
  - the `/v1/*` endpoints and `/local/*`
  - `cfk_` tokens, the Host allowlist and url-guard
  - streaming, pass-through, `X-Codefree-Route` and the usage log
- **Done:** gateway e2e tests pass with fixture providers.

### P1-07 [x] Profiles and aliases

- **Read:** 04-gateway (profiles, model aliases).
- **Make:** pinned and auto modes, aliases, and errors that state exactly what's wrong.
- **Done:** routing tests pass.

### P1-08 [x] CLI core

- **Read:** 07-clients (CLI); 06-crypto (unlock); 09-hosting (discovery).
- **Make:**
  - commands: `login`, `logout`, `whoami`, `unlock`, `lock`, `providers`, `models`, `profiles`, `chat`, `gateway`, `tokens`, `sync`, `doctor`, `usage`
  - keychain storage, discovery, exit codes and `--json`
- **Done:** CLI tests pass on Windows, macOS and Linux runners.

### P1-09 [x] setup and launch

- **Read:** 04-gateway (external agents); 13-engineering.
- **Make:**
  - `registry/tools`
  - setup, launch and `--dry-run` for Claude Code, Codex, Cline, Continue and Aider, plus `setup generic`
  - autostart for the gateway
- **Done:** snapshot tests of every tool's written config pass, including `--dry-run` diffs.

### P1-10 [x] Local mode and merge

- **Read:** 05-accounts-sync (local mode); 06-crypto (local master key).
- **Make:** local custody of keys, and the merge on first sign-in.
- **Done:** a test takes a device from local mode, through sign-in, to a merged and synced state.

### P1-11 [x] Catalog pipeline

- **Read:** 04-gateway (catalog, browser field); 15-open-questions (Q6, Q7, Q11).
- **Make:**
  - `packages/catalog`, which loads and verifies the catalog
  - `.github/workflows/catalog.yml`: build, CORS probe, sign, deploy as a static asset, mirror
  - about 60 manifests in total
- **Done:** a signed catalog is served, and clients reject a tampered one.

### P1-12 [x] Web shell (review: CSP)

- **Read:** 07-clients (web app); 10-security (CSP); 06-crypto (setup, unlock).
- **Make:**
  - the app scaffold, replacing `apps/web/spike` and `scripts/build-spike.mjs`
  - CSP headers sent from apps/api
  - sign-in, vault setup and unlock
  - the IndexedDB store, the outbox and the offline banner
- **Done:** Playwright covers sign-in, vault setup and unlock.

### P1-13 [x] Web pages

- **Read:** 07-clients (pages); 07-clients (UX rules).
- **Make:** Providers, Keys, Profiles, Devices (with `/device` and `/connect/vscode`), Settings, Setup, Privacy and Terms.
- **Done:** Playwright tests pass, and an axe check finds no serious violations.

### P1-14 [x] Playground

- **Read:** 07-clients (Playground); 04-gateway (browser field).
- **Make:** direct calls through `packages/adapters`, copy as code, and history.
- **Done:** Playwright streams answers from 3 fixture providers (Gate B check 3).

### P1-15 [x] Ops workflows

- **Read:** 09-hosting (CI/CD, discovery); 16-operations (backups, monitoring).
- **Make:**
  - `deploy.yml`, `uptime.yml`, `quota-watch.yml`
  - the in-process live hub for the Docker server (until then, self-hosted clients sync on start, on focus and after their own pushes)
  - `ops/endpoints.json`
  - `ops/backup` and `ops/restore/verify.ts`
  - a docs note on setting up the private backups repo
- **Done:** deploys from main work, and a restore drill passes locally.

### P1-16 [x] Release pipeline

- **Read:** 09-hosting (CI/CD).
- **Make:**
  - `release.yml`: binaries, checksums, Sigstore, SBOM, npm, Homebrew, Scoop, winget
  - `install.sh` and `install.ps1`
- **Done:** a tagged dry-run release produces every artifact.

### P1-17 [ ] Gate B

- **Done:**
  - Every Gate B check passes, including the budget test.
  - The maintainer's security review is complete.
  - STATUS.md says Phase 2.

## Phase 2: Coding (gate: 11-roadmap.md, Gate C)

The agent is Codefree's own engine behind AgentEngine (ADR-015). Its only provider is the local gateway. `packages/agent` stays runtime-neutral (R6): files and commands go through a Workspace interface that `apps/cli` implements.

### P2-00 [x] Expand Phase 2 tasks

### P2-01 [x] Gate C tests (failing)

- **Read:** 11-roadmap (Gate C); 07-clients (CLI, VS Code, AgentEngine).
- **Make:**
  - `e2e/gate-c` with one `it.todo` per Gate C check, each naming its task
  - a small sample repo with one failing test, which the agent must make pass
  - a scripted fixture model (recorded tool-calling turns), so Gate C needs no live keys
- **Done:** `pnpm gate:c` runs, and every check is still a todo.

### P2-02 [x] AgentEngine interface and contract suite

- **Read:** 07-clients (AgentEngine); 13-engineering.
- **Make:**
  - the AgentEngine types in `packages/agent`: sessions, prompts, the event stream, permission requests and modes (Ask before edits, Edit automatically, Plan)
  - a contract suite any engine must pass, like the sync store suite
  - a fake engine that passes it
- **Done:** the contract suite passes against the fake engine in Node and workerd.

### P2-03a [x] Agent safety rules and tools (review)

- **Read:** 10-security (agent damage; code and secrets sent to providers).
- **Made** (`packages/agent`):
  - `safety.ts`: `workspacePath` (no absolute paths, no `..` escape, no `.git`), `isSecretFile`, and `commandRisk` (safe, ask or never, decided by the riskiest part of a command)
  - `workspace.ts`: the Workspace interface and MemoryWorkspace
  - `tools.ts`: the six tools; the permission gate for each mode (a secret file asks every time); the undo journal; a line diff for permission requests
  - the reference engine now uses these rules, so the contract suite pins them
- **Done:** tests cover path escapes, secret files, command ratings, the gate and undo.

### P2-03b [x] The CLI's Workspace on disk (review)

- **Read:** 10-security (agent damage).
- **Make:**
  - the Workspace in `apps/cli`: every path resolved against the real path of the root, so symlinks can't lead outside
  - list that skips `.git`, `node_modules` and the ignored folders
  - exec through the platform shell, with a timeout and cancel that stop the whole process tree
  - the undo journal on disk, byte for byte, including binary files
- **Done:** tests cover symlink escapes, timeouts, cancel, and undo restoring files byte for byte.

### P2-04 [x] Agent loop

- **Read:** 04-gateway (endpoints, profiles); 07-clients (engine).
- **Make:**
  - model calls through the local gateway only (OpenAI Chat with tools)
  - the tool loop, with permission requests on the event stream
  - the text-action fallback for models without tool calling (`recoverToolCalls`)
  - a context budget that trims old tool output, and cancellation
- **Done:** with the scripted fixture model, the engine makes the sample repo's failing test pass, and it passes the P2-02 contract suite.

### P2-05 [x] CLI agent commands

- **Read:** 07-clients (CLI conventions); 08-data-api (client tables).
- **Make:**
  - `codefree code [task]`: interactive; streams events, asks for permission in the terminal, and offers Undo all at the end
  - `codefree run "<task>" --json`: headless; JSON-lines events; permissions from flags (`--allow-edits`, `--allow-commands safe|all`); exit codes
  - `codefree serve --stdio`: JSON-RPC 2.0 over stdio that exposes AgentEngine
  - agent sessions in the client SQLite database (a migration, then `embed-migrations`)
- **Done:** `run --json` passes Gate C1 from the terminal, and `serve --stdio` passes the contract suite over a pipe.

### P2-06 [x] VS Code extension shell (review: webview CSP)

- **Read:** 07-clients (VS Code); 05-accounts-sync (IDE connect); 10-security (CSP).
- **Make:**
  - `apps/vscode`, built with esbuild
  - the panel webview with a strict CSP
  - sign-in through `/connect/vscode` and the `vscode://codefree.codefree/connect` handler (PKCE, SecretStorage)
  - finding the CLI, or downloading it on first run from the release with its checksum checked
  - starting `codefree serve --stdio`
- **Done:** tests sign the extension in against the in-process API and talk to `serve --stdio`.

### P2-07 [x] VS Code agent experience

- **Read:** 07-clients (VS Code features and modes).
- **Make:**
  - chat in the panel, with the three modes
  - the diff review (accept or reject each file) and Undo all
  - risky commands always ask
  - "Ask about this" and "Fix with…"
- **Done:** Gate C1 and C2 pass from VS Code.

### P2-08 [x] Gateway `/v1/embeddings`

- **Read:** 04-gateway (endpoints, adapters, profiles).
- **Make:**
  - embeddings in `packages/adapters`: OpenAI-compatible providers, plus the protocol adapters that support them
  - routing to embedding models, by profile or by `provider/model`
  - catalog facts for embedding models (dimensions)
- **Done:** fixture-replay tests through the gateway pass, and an OpenAI SDK request shape works unchanged.

### P2-09 [x] Gateway `/mcp` (review)

- **Read:** 04-gateway; 08-data-api (`mcp_server`); 14-decisions (ADR-027).
- **Make:**
  - MCP Streamable HTTP on the gateway: Codefree's own tools and the user's MCP servers (ADR-027)
  - per-device approval of each MCP server, by a fingerprint of its command and arguments
  - `mcp_server` sync items: configs without machine paths
  - token scopes for MCP access
- **Done:** an MCP client lists and calls tools in fixture tests. A token without the scope is refused, and an unapproved or changed server doesn't start.

### P2-10 [x] Catalog: about 120 providers, tool-calling probes and recovery

- **Read:** 04-gateway (catalog); 14-decisions (ADR-028); 15-open-questions (Q11).
- **Make:**
  - about 60 more manifests
  - a weekly tool-calling probe per model with the maintainer's free-tier keys (ADR-028), recording `verified`, `broken` or `recovered` in the catalog
  - coding profiles that prefer models with verified tool calling
- **Done:** the catalog build includes probe results, and a fixture run marks one model broken and one recovered.

### P2-11 [x] Playground images (review: CSP)

- **Read:** 07-clients (Playground).
- **Make:**
  - image attachments: paste, drop or pick
  - images sent as image parts to vision models (the catalog's vision fact), with size limits
  - images in the encrypted local history
- **Done:** Playwright sends an image to a fixture vision provider and the request carries it. For a model without vision, the UI refuses the image.

### P2-12 [x] VS Code release

- **Read:** 09-hosting (release.yml).
- **Make:**
  - VSIX packaging in release.yml
  - publishing to the Marketplace and Open VSX (tokens)
  - the extension's CLI download, from the same release
- **Done:** a dry-run release produces the VSIX.

### P2-13 [ ] Gate C

- **Done:**
  - Every Gate C check passes.
  - The maintainer reviews the agent's tools and the extension's webview.
  - STATUS.md says Phase 3.

## Phase 3: Hub at scale (gate: 11-roadmap.md, Gate D)

More providers that stay working, more places to use them: ACP editors, inline completions, the desktop app and media endpoints. Everything still runs on the user's machine, and the hosted part stays on the free plan with room to spare (Gate D4).

### P3-00 [x] Expand Phase 3 tasks

### P3-01 [x] Gate D tests (failing)

- **Read:** 11-roadmap (Gate D); 09-hosting (budget).
- **Make:**
  - `e2e/gate-d` with one `it.todo` per Gate D check, each naming its task
  - `pnpm gate:d`
- **Done:** `pnpm gate:d` runs, and every check is still a todo.

### P3-02 [x] Nightly provider probe and auto-disable

- **Read:** 04-gateway (catalog, tool-calling quality); 14-decisions (ADR-020, ADR-028).
- **Make:**
  - a nightly liveness probe per cloud provider, with no key: `GET {base}/models` must answer like the manifest says (200, or 401/403 with a JSON error). Local servers and URLs with placeholders aren't probed
  - the result in the catalog (`probe: {ok, checked, detail}`); a provider that fails is marked `disabled` in that night's build, and enabled again when it passes
  - catalog.yml runs it with the CORS probe; a disabled provider opens no issue on its own, but the build log lists it
- **Done:** a fixture run disables a provider that fails and enables it again once it passes, within one build each.

### P3-03 [x] Clients honor disabled providers

- **Read:** 04-gateway (routing); 07-clients (web Providers page, CLI).
- **Make:**
  - the router skips routes on a disabled provider and names the gap ("is disabled by the nightly probe")
  - the web Providers page hides disabled providers from the catalog, and shows a notice with the probe's detail on a connection to one
  - `codefree providers list` and `doctor` say which connections are disabled
- **Done:** tests cover each: a disabled provider is skipped, explained, and comes back when the catalog enables it.

### P3-04a [x] Catalog to 150 providers

- **Read:** 04-gateway (manifest); 15-open-questions (Q11).
- **Make:** about 35 more manifests, each with `terms_url` checked for clauses against third-party or browser clients (Q11).
- **Done:** the registry tests pass and the probe passes for each new cloud provider.

### P3-04b [x] Catalog to 120 passing cloud providers (ADR-031)

- **Read:** as P3-04a; 14-decisions (ADR-031).
- **Made:** 10 more manifests (160 in all), each probed live before it went in: 124 cloud providers pass (local servers and URLs with placeholders aren't probed, so they don't count). Gate D1.1 now reads the published catalog's probe results.
- **Done:** a live run of the probe counts 124 passing cloud providers. D1.1 passes once catalog.yml publishes a catalog with probe results (it needs `CATALOG_SIGNING_KEY`).

### P3-05 [x] Gateway `/v1/completions` (fill-in-the-middle)

- **Read:** 04-gateway (endpoints, adapters).
- **Make:**
  - OpenAI completions in and out, with `prompt` and `suffix`
  - adapters for the providers that do fill-in-the-middle: OpenAI-compatible `suffix`, and the dedicated FIM endpoints some providers have (Codestral, DeepSeek)
  - FIM facts in the manifests (`fim: {style, models}`), carried by the catalog and the CLI's provider directory, and routing to those models only
- **Done:** fixture-replay tests through the gateway pass for each adapter, and a model without FIM is refused with the gap named.

### P3-06 [x] VS Code inline completions

- **Read:** 07-clients (VS Code); 04-gateway (`/v1/completions`).
- **Make:**
  - an inline completion provider that asks `/v1/completions` through `serve --stdio` (a `complete` method), with debounce and cancel
  - a setting to pick the profile, off by default; secret files never get completions (`isSecretFile`)
- **Done:** tests drive the provider against the real `serve --stdio` and a fixture FIM model; a secret file gets nothing.

### P3-07 [x] `codefree acp` (review)

- **Read:** 07-clients (ACP editors, AgentEngine); 10-security (agent damage).
- **Make:**
  - `codefree acp`: the Agent Client Protocol over stdio, bridging AgentEngine (sessions, prompts, updates, permission requests, cancel)
  - the editor's permission answers map to the engine's; the modes map to ACP session modes
  - setup notes for Zed and JetBrains in the docs
- **Done:** an ACP editor fixture drives the bridge (sessions, modes, updates, permissions, cancel; ACP has no session listing or undo, so the rest of the AgentEngine contract stays with `serve --stdio`), and the sample repo's failing test passes through `codefree acp` (the maintainer checks Zed and one JetBrains IDE for Gate D2).

### P3-08 [x] Gateway media endpoints

- **Read:** 04-gateway (endpoints, adapter tiers).
- **Make:**
  - `/v1/images/generations`, `/v1/audio/speech` and `/v1/audio/transcriptions` in OpenAI's shapes, for the OpenAI-compatible providers that serve them
  - media models in the manifests (`media_models`: kind image, speech or transcription), and routing to them only
- **Done:** fixture-replay tests pass for each endpoint, and an OpenAI SDK request shape works unchanged.

### P3-09a [x] Pairing in the gateway and the CLI (review: gateway auth and CORS)

- **Read:** 04-gateway (Pairing); 10-security (a web page attacking the local gateway).
- **Make:**
  - pairing: a page asks (`POST /pair/request`) and shows a code; `codefree gateway pair` shows the asking origin and takes the code; the page then polls once for a token bound to its origin
  - the gateway allows a paired origin's CORS requests, and only with that origin's token; a page can't use any other token, and the token doesn't work outside the page
  - `local_token.origin`, and the origin in `codefree tokens list`
- **Done:** gateway and CLI tests pair, use the token from the page only, refuse a wrong code, and refuse the token after it is revoked.

### P3-09b [x] Playground through the local gateway (review: web CSP)

- **Read:** 04-gateway (Pairing); 07-clients (Playground); 15-open-questions (Q10).
- **Make:**
  - the Playground's pairing screen: ask, show the code, poll, keep the token on this device
  - the Playground routes through the gateway when paired, so every connection works, not only browser-enabled ones
  - CSP `connect-src` for the loopback gateway
  - a prototype for Chrome's Local Network Access, closing Q10
- **Done:** a browser test pairs, sends through the gateway, and is refused after the token is revoked; an unpaired origin gets nothing.

### P3-10 [x] Playground compare

- **Read:** 07-clients (Playground).
- **Make:** side-by-side compare: one prompt to two or three models at once, each with its stats; saved in the encrypted history.
- **Done:** a browser test compares two fixture models and the history keeps both answers.

### P3-11a [x] Desktop app shell (review: Electron security)

- **Read:** 07-clients (desktop); 03-stack; 10-security (desktop app).
- **Make:**
  - `apps/desktop`: Electron with the web UI built in (served from `app://codefree`) and the CLI as a sidecar
  - context isolation on, Node integration off, a sandboxed renderer, no remote content, the web CSP, and a preload that exposes only what the UI needs
- **Done:** tests start the app headless, load the UI, and talk to the sidecar; the security settings are checked by a test.

### P3-11b [x] Desktop sign-in through the CLI (review: session code)

- **Read:** 05-accounts-sync (device sessions; ACP and desktop reuse the CLI session); 07-clients (desktop).
- **Make:**
  - the account API goes through `codefree bridge --stdio`, which adds the CLI's session, so neither the page nor the app's process holds a token
  - signed out: the UI offers "Sign in with the CLI", which runs `codefree login` through the sidecar
  - the account pages say what a CLI session can't do (manage devices and the account: on the web)
- **Done:** a test signs the CLI in against a test server, the desktop UI loads the account through it, and signing out the CLI signs the app out.

### P3-12 [x] Desktop tray and gateway

- **Read:** 07-clients (desktop).
- **Make:** the tray: start and stop the gateway, its status, open the Playground (routed through the local gateway), and quit.
- **Done:** tests drive the tray's actions against the sidecar gateway.

### P3-13 [x] Desktop packaging and release

- **Read:** 09-hosting (release.yml).
- **Make:**
  - installers for Windows, macOS and Linux in release.yml (dry runs too), at the CLI's version
  - a smoke test in CI on each OS: the packaged app starts and answers
- **Done:** a dry-run release produces the three installers, and the smoke test passes on all three (Gate D3).

### P3-14 [x] SignPath signing (review: release signing)

- **Read:** 09-hosting (release.yml); 15-open-questions (Q9).
- **Make:** Windows binaries (the CLI and the desktop app) signed through SignPath in release.yml, skipped with a warning until the project is approved.
- **Done:** a dry run shows the signing step, and the docs say how to verify a signature. Q9 closes when SignPath answers.

### P3-15 [x] Free-limit headroom

- **Read:** 09-hosting (budget, limits); 16-operations (quota-watch).
- **Make:**
  - the budget test measures Phase 3's traffic too (the desktop app, ACP and pairing add none to the API, and the test proves it)
  - a check that each free limit keeps at least 30% headroom at the target user count, and quota-watch alerts at 70%
- **Done:** the headroom check passes (Gate D4).

### P3-16 [ ] Gate D

- **Done:**
  - Every Gate D check passes.
  - The maintainer reviews the desktop app's security settings. (The check of ACP in Zed and a JetBrains IDE by hand is deferred: ADR-037.)
  - STATUS.md says Phase 4.

## Phase 4: Platform (gate: 11-roadmap.md, Gate E)

A public page for the registry, plugins that are data, and chats that move between devices by file. Teams, chat sync and Cloudflare sign-in are out (ADR-038), and nothing in Phase 4 adds a hosted request.

### P4-00 [x] Expand Phase 4 tasks

### P4-01 [x] Gate E tests (failing)

- **Read:** 11-roadmap (Gate E).
- **Make:**
  - `e2e/gate-e` with one `it.todo` per Gate E check, each naming its task
  - `pnpm gate:e`
- **Done:** `pnpm gate:e` runs, and every check is still a todo.

### P4-02 [x] MCP server manifests

- **Read:** 04-gateway (MCP, external agents); 12-repo (registry); 14-decisions (ADR-030, ADR-038).
- **Make:**
  - `registry/schema/mcp.schema.json` and `registry/mcp/<id>.yaml`: name, homepage, license, the command and arguments, and the names of the env values the server needs (never the values)
  - about 10 well-known servers to start, each with its source and license checked
  - `registry/generated` builds them into the CLI, as it does tool manifests (the catalog doesn't change)
  - `codefree mcp add <name> --from <id>` fills in the command and arguments and asks for the env values; the server is still approved on each device (ADR-030)
- **Done:** the registry tests check every MCP manifest, and a test adds one with `--from`, approves it and lists its tools through `/mcp`.

### P4-03 [x] Plugins: manifests added on a device (review)

- **Read:** 04-gateway (manifest, external agents, MCP); 10-security; 14-decisions (ADR-030, ADR-038).
- **Make:**
  - `codefree registry add <file>`, `list` and `remove <id>`: a provider, tool or MCP server manifest from a file, checked against the registry's schema and kept in the CLI's home. Codefree never fetches one from a URL
  - a local manifest is marked local everywhere, and can't take an id the catalog or the registry has, so it can't send a catalog provider's key to another URL
  - the gateway routes to a local provider like a catalog one; `codefree setup <id>` and `launch` take a local tool; `codefree mcp add --from <id>` takes a local MCP server
  - approval on each device, as for MCP servers (ADR-030): before a local tool's `setup` writes its config file or `launch` runs its command, the CLI shows the path and the command and asks; the approval holds a fingerprint of them, so a changed manifest asks again
  - a connection made from a local provider syncs as a custom connection (base URL and models, like any OpenAI-compatible URL), so the sync format doesn't change
  - `codefree doctor` lists local manifests and any that no longer pass their schema
- **Done:** tests add each kind and use it; a manifest that fails its schema or takes a known id is refused with the reason; a changed tool manifest asks for approval again; `doctor` reports a broken one.

### P4-04 [x] Registry site

- **Read:** 09-hosting (static assets, budget); 07-clients (UX rules); 04-gateway (manifest, catalog).
- **Make:**
  - a build step that writes static pages from `registry/` and the signed catalog into the web build (`dist/registry/`): an index with a filter, and a page per provider, tool and MCP server
  - a provider page: base URL, sign-up and key links, free tier, browser (CORS) support, terms, and the nightly probe's result and date. A tool page: what `codefree setup` changes. An MCP page: the command and the env names it needs
  - each page shows the command to use it (`codefree providers add`, `codefree setup`, `codefree mcp add --from`) and links to its manifest on GitHub to propose a change
  - with no published catalog yet, the site builds from `registry/` alone and says the probe hasn't run
  - the web CSP; the list works without JavaScript (a small script only filters it)
  - deploy.yml builds it with the web app; `run_worker_first` doesn't cover `/registry/*`, so the Worker never runs for it
- **Done:** a test builds the site from fixture manifests and a fixture catalog, checks every entry has a page with working links, runs axe on the index and one page of each kind, and checks the Worker's routes leave `/registry/*` to static files.

### P4-05 [x] Contributing to the registry

- **Read:** 12-repo (registry, licensing); 15-open-questions (Q11).
- **Make:**
  - GitHub issue forms for adding a provider, a tool or an MCP server, and for reporting a broken entry, linked from each site page
  - a guide to writing a manifest: the schemas, CC0, checking the provider's terms (Q11), and running the registry tests
  - a pull request template for manifest changes
- **Done:** the forms and template validate (GitHub's issue-form schema in a test), and the guide's example manifest passes the registry tests.

### P4-06 [ ] Chat export file (review; deferred, ADR-039)

- **Read:** 06-crypto; 07-clients (Playground history); 14-decisions (ADR-013, ADR-038).
- **Make:**
  - a versioned file format for exported chats: a header with the KDF's salt and parameters, then the chats sealed with a key derived from a passphrase the user picks. It uses packages/crypto's existing KDF and AEAD; no new primitives
  - `exportChats(chats, passphrase)` and `importChats(bytes, passphrase)`: a wrong passphrase, a changed byte, a cut-off file or an unknown version fails, and nothing is imported
  - the format and its test vectors in 06-crypto
- **Done:** round-trip, wrong passphrase, tampering, truncation and version tests pass in Node, the browser and Bun.

### P4-07 [ ] Playground export and import (deferred, ADR-039)

- **Read:** 07-clients (Playground, UX rules).
- **Make:**
  - History gets "Export chats" (all, or the ones picked), which saves a `.codefree-chats` file, and "Import chats", which reads one
  - the passphrase is asked twice on export, with a strength hint, and never stored
  - import merges by chat id: a chat already here is kept unless the file's copy is newer. It says how many chats were added, updated and skipped
  - the desktop app saves and opens the file through its own dialogs (the same web UI)
  - accessibility checks, and still no hosted call
- **Done:** a browser test exports two chats, imports them into another profile's vault and gets the same chats, and a wrong passphrase imports nothing and says so; the desktop test saves and opens a file.

### P4-08 [ ] Gate E

- **Done:**
  - Every Gate E check passes, but E3, deferred with P4-06 and P4-07 (ADR-039).
  - The maintainer reviews the local manifests and their approvals (P4-03); the chat export format (P4-06) waits with it.
  - STATUS.md says Phase 4 is done.

## Phase 5: Simple (gate: 11-roadmap.md, Gate F)

Sign in, pick a provider, paste a key, pick a model, use it (ADR-040 to ADR-044). New parts land beside the old ones and the clients move over; then the old layers go (P5-12), so every task keeps the suite green. The test accounts' synced data is reset, not migrated: nothing has launched.

### P5-00 [x] Expand Phase 5 tasks

### P5-01 [x] Gate F tests (failing)

- **Read:** 11-roadmap (Gate F).
- **Make:** `e2e/gate-f` with one `it.todo` per Gate F check, each naming its task; `pnpm gate:f`.
- **Done:** `pnpm gate:f` runs, and every check is still a todo.

### P5-02 [x] The settings document

- **Read:** 14-decisions (ADR-041, ADR-042); 08-data-api.
- **Make:**
  - the document's schema (zod) and version: connections (provider, label, base URL, enabled, models, the chosen model), profiles, aliases, preferences, MCP server configs; never a key
  - changes as pure functions (connect, disconnect, enable, pick a model, set a preference…), so a client re-applies its change after a conflict
  - a size cap of 8 KB per account, with the reason when a change would pass it
- **Done:** unit tests cover every change, a conflict re-applied on a newer document, and the cap.

### P5-03 [x] Keys encrypted on the server (review)

- **Read:** 06-crypto; 10-security; 14-decisions (ADR-041).
- **Make:**
  - AES-256-GCM under `KEY_ENCRYPTION_KEY` (a Worker secret, with a key id so a second key can take over), with the user id and connection id as associated data
  - encrypt on write, decrypt only for a device session; the hint (last four characters) for the website
  - setup and rotation in 16-operations; the secret kept apart from backups (ops/backup)
- **Done:** tests show D1 holds ciphertext, a key moved to another user or connection fails to open, a rotated key still opens old rows, and no log line carries a key.

### P5-04 [x] Settings and keys API (review)

- **Read:** 08-data-api; 05-accounts-sync; 09-hosting (budget).
- **Make:**
  - `GET /api/v1/settings` (ETag; `If-None-Match` answers 304) and `PUT /api/v1/settings` (`If-Match`; a stale version gets 412)
  - `PUT` and `DELETE /api/v1/keys/<connection>`; `GET /api/v1/settings?keys=1` returns keys only to a device session
  - D1 tables for the document and the keys, the burst limit (ADR-023), and the session's last-seen write at most once a day
- **Done:** API tests cover reads, 304s, conflicts, the cap, who gets keys, and the rows each call reads and writes.

### P5-05 [x] Daily usage totals

- **Read:** 14-decisions (ADR-043); 07-clients (usage).
- **Make:**
  - `POST /api/v1/usage` takes a device's totals per day, provider and model (tokens in and out, requests) and any balances; `GET /api/v1/usage?days=` for the dashboard
  - one row per user per month (an upload writes each month it touches once; a 90-day read is four rows at most); the daily cron drops months older than about 90 days
- **Done:** API tests cover an upload, a repeat upload of the same day (no double count), the 90-day cut, and the rows written.

### P5-06 [x] CLI on the settings document

- **Read:** 07-clients (CLI); 04-gateway (routing); 14-decisions (ADR-042).
- **Make:**
  - `codefree login` with no passphrase; the document cached in the local database; read on start (at most every 10 minutes) and before a change, written with its version
  - `providers`, `models`, `profiles` and `mcp` commands change the document; keys go to `/api/v1/keys`
  - the gateway re-reads when it meets a model or key it doesn't have, or a provider rejects a key (at most every 5 minutes), and every 6 hours while in use
  - without an account, everything stays local, as today (R4)
- **Done:** CLI tests sign in, connect, pick a model and chat with no passphrase; a key added on another device works on the first request; the request counts match the budget.

### P5-07 [x] Usage upload and balances

- **Read:** 14-decisions (ADR-043); 04-gateway.
- **Make:**
  - the CLI uploads its daily totals once a day (on start, or from a running gateway), for the days since its last upload
  - balances from providers that report one to the user's key (each adapter says if it can), fetched by the device, never the server
  - `codefree usage` shows totals and what remains where known
- **Done:** tests cover the upload, a missed day caught up, and a balance shown and uploaded.

### P5-08 [x] Website: landing, downloads and setup

- **Read:** 07-clients (UX rules); 09-hosting (static assets).
- **Make:**
  - a static landing page, a download page (Windows desktop app, CLI, VS Code extension, other clients) and a setup page per client (terminal, editors, agents, MCP), built like the registry site
  - Sign in and Sign up (the first sign-in, Google or GitHub)
  - the Playground, compare and the gateway pairing UI removed from the website
- **Done:** browser tests open each page with the web CSP and run axe; the Worker's routes leave them to static files; no Playground route remains.

### P5-09 [x] Website: the dashboard

- **Read:** 07-clients (web app); 14-decisions (ADR-040, ADR-043).
- **Make:**
  - providers (browse the catalog, connect with a key, enable or disable, disconnect), models (browse, pick the default per provider and profile), usage (daily totals, remaining where reported), profile and settings, devices, account deletion
  - no passphrase screens; the CSP's connect-src is `'self'` only, without `'wasm-unsafe-eval'` or the loopback gateway
- **Done:** browser tests walk sign-in to a connected provider and a chosen model, show usage, and check the website never receives a plaintext key.

### P5-10 [x] Desktop app: account screens and chat

- **Read:** 07-clients (desktop); 10-security (desktop app).
- **Make:**
  - the dashboard's screens through the bundled CLI, signed in from the app
  - a chat that sends to the bundled CLI's gateway with a token the app gets from the CLI (no pairing), and keeps its history on the computer
  - the tray as today
- **Done:** the desktop tests sign in, connect a provider, pick a model and chat with a scripted model; the packaged app's smoke test passes.

### P5-11 [x] VS Code on the settings document

- **Read:** 07-clients (VS Code).
- **Make:** sign-in, providers and keys, model choice and usage in the extension, through the settings API or the CLI.
- **Done:** extension tests connect a provider and pick a model with no passphrase.

### P5-12 [x] Remove the old layers (review)

- **Read:** 14-decisions (ADR-040 to ADR-042).
- **Make:**
  - remove the Durable Object (a wrangler migration deletes the class), live sockets, item sync and its tables, the vault, passphrase, recovery and key-rotation code, pairing, and the browser CORS probe
  - a D1 migration drops the old tables (the test accounts' data is reset)
  - the gate checks that test removed features point to the decision that removed them
- **Done:** no code, route, table or doc describes a removed layer; the full suite passes.
- **Landed with it:** the budget test on the new API (the old one ran the removed sync engine), and doc/09's request budget with its measured days; Gate E3 points to ADR-040, so Gate E passes.

### P5-13 [x] Capacity for about 10,000 daily users

- **Read:** 09-hosting (budget, headroom); 14-decisions (ADR-044).
- **Make:** the budget test simulates a day per client mix on the new API (landed with P5-12); the headroom plan uses the new budget; doc/09 recalculated.
- **Done:** every simulated day stays within 7 Worker requests, 60 rows read and 5 written per user, and the plan keeps 30% headroom at 10,000 daily users.

### P5-14 [ ] Gate F

- **Done:**
  - Every Gate F check passes.
  - The maintainer reviews the key encryption (P5-03), the settings and keys API (P5-04) and the removals (P5-12).
  - STATUS.md says Phase 5 is done.
- **Progress:** every Gate F check is real and passes (2026-12-01); F5 added a test that no log line holds a key and a check that a backup export holds keys only sealed. Open on the maintainer's reviews.

## Phase 6: Free (gate: 11-roadmap.md, Gate G)

Every free model on every client, with a full local control center (ADR-045 to ADR-052). The free list (P6-02) comes first, because every later task shows or routes only what it allows. Test accounts' synced data is reset, not migrated: nothing has launched. Languages come after this phase.

### P6-00 [x] Expand Phase 6 tasks

### P6-01 [x] Gate G tests (failing)

- **Read:** 11-roadmap (Gate G).
- **Make:** `e2e/gate-g` with one `it.todo` per Gate G check, each naming its task, and `pnpm gate:g`.
- **Done:** `pnpm gate:g` runs, and every check is still a todo.

### P6-02 [ ] The free list

- **Read:** 04-gateway (catalog); 14-decisions (ADR-045, ADR-046, ADR-028).
- **Make:**
  - the free list's schema in `packages/catalog`, with one rule per provider:
    - which models are free: the whole free plan, a zero price in the provider's own list, or named models (ids or patterns), plus excluded ids
    - how they stay free: a **free model** (never billed) or a **free plan** (billed once billing is on)
    - each model's size class (frontier, large, medium or small)
    - the published limits (requests and tokens per minute and per day, and tokens per month)
    - whether the provider needs a key, its billing note, the source page and the date it was checked
  - the first list, written from each provider's own pages, starting with the maintainer's provider checklist
  - the catalog build marks every model free or not, with its size class, and keeps paid models (hidden)
  - the nightly probe checks each free model still answers within its free plan
- **Done:** catalog tests cover each rule and both kinds, show that a model priced above zero is never free and that a rule without a source is refused, and check the signed output.

### P6-03 [ ] Free models only

- **Read:** 04-gateway (routing, profiles); 07-clients; 14-decisions (ADR-045, ADR-046).
- **Make:**
  - **Gateway:** routes only to free models. A request that names a paid model gets a 403 with the reason, and profiles and fallbacks skip paid models. A quota error waits or moves to another free model, never to a paid one.
  - **"Needs a paid plan" answers:** a provider's answer that a model needs a paid plan marks that model not free on the device, and the device's next settings write carries the mark.
  - **Clients:** every client shows free models only, with paid ones kept in the data. The Models page's Free and Paid sections go. Providers with no free model aren't offered. Keyless providers connect in one click. Each free model shows **Free model** or **Free plan**, and the billing note shows at connect and on free-plan models only.
  - **Paid-plan warning:** the gateway compares the limits a provider reports with its replies (rate-limit headers) with the free plan's. When they're higher, the key is marked "looks like a paid plan" on the device, the next settings write carries the mark, and every client shows the warning on that key. The key keeps working, and no request is added.
- **Done:** gateway tests refuse a paid model by name, skip paid models in fallbacks, and mark a key whose reported limits are above the free plan's. Browser and CLI tests show no paid model, the two labels, the billing note and the paid-plan warning.

### P6-04 [ ] Sign-in required everywhere (review)

- **Read:** 05-accounts-sync; 07-clients; 14-decisions (ADR-049).
- **Make:**
  - **CLI:** signed out, every command except `login`, help and version stops with a message to sign in.
  - **Gateway:** doesn't start or answer while signed out.
  - **Desktop app and VS Code:** signed out, they show only sign-in.
  - **First sign-in:** merges local data into the account, as it does today.
  - **Old assumptions:** the docs, tests and gate checks that assume no account move to ADR-049.
- **Done:** each client's tests show the signed-out behavior, and the existing suites pass signed in.

### P6-05 [ ] The server lists models (review)

- **Read:** 08-data-api; 10-security; 09-hosting (budget, CPU limit); 14-decisions (ADR-047).
- **Make:**
  - **On key save:** `PUT /api/v1/keys/<connection>` also lists the provider's models with that key, in the same request:
    - it calls only the catalog's model-list address, with a 5-second timeout, a 2 MB cap and no redirect to another host
    - it applies the free list and writes the free ids into the settings document
  - **Refresh:** `POST /api/v1/connections/<id>/models` refreshes one connection, under the burst limit. The dashboard calls it when a list is more than a day old.
  - **Errors:** a failed list (bad key, provider down) is saved on the connection, never with the key.
- **Done:** API tests with a scripted provider show:
  - the free ids saved and paid ids dropped
  - only the list address called
  - no log line holding the key
  - CPU time within the free plan on the largest recorded list
  - the rows each call reads and writes

### P6-06 [ ] Auto and Manual

- **Read:** 04-gateway (profiles, strategy); 14-decisions (ADR-048).
- **Make:**
  - **Settings document:** a model mode (Auto or Manual) and Manual's entries (provider, model, on or off, priority), as pure changes within the 8 KB cap.
  - **Gateway:** Auto orders free models by size class, then by score. Manual uses the ordered strategy over the user's list.
  - **CLI:** `codefree models mode auto|manual`, `enable`, `disable` and `order`.
- **Done:** unit tests cover both orders, sync tests carry the mode between clients, and gateway tests route in both modes.

### P6-07 [ ] Fuller usage totals

- **Read:** 14-decisions (ADR-043, ADR-051); 08-data-api (usage).
- **Make:**
  - device totals add requests, failures, average latency and time to first token, per tool
  - the upload, the API and the dashboard read carry them
  - the usage cap re-measured in doc/09
- **Done:** API and upload tests cover the new fields, and a size test keeps 90 days under the cap.

### P6-08 [ ] The design system (review: CSP)

- **Read:** 14-decisions (ADR-052); 07-clients (UX rules); `packages/ui`.
- **Make:**
  - **Tokens:** color, type, spacing, radius, shadow and motion, for light and dark modes.
  - **Fonts:** Inter and JetBrains Mono bundled, with `font-src 'self'`.
  - **Components:**
    - app shell with sidebar, page header, command palette
    - button, icon button, input, select, switch
    - tabs, table with sorting, list, card, badge
    - dialog, popover, tooltip, toast, empty state
    - bar, line and sparkline charts
  - keyboard navigation throughout
  - a gallery page for the tests
- **Done:** browser tests render every component in both modes with axe, and no external font or style host is used.

### P6-09 [ ] Website on the new design

- **Read:** 07-clients (web app); 14-decisions (ADR-040, ADR-052).
- **Make:**
  - the landing, download, setup, sign-in and legal pages
  - the dashboard: Providers and keys, Models (Auto and Manual), Usage and analytics, Profiles, Devices, Settings
  - all of it on the design system, with the command palette for navigation
- **Done:** browser tests walk every page in both modes with axe, and the Gate F website checks still pass.

### P6-10 [ ] Desktop app shell and tray

- **Read:** 07-clients (desktop); 10-security (desktop app).
- **Make:**
  - the app on the design system, with its device-only pages behind the bundled CLI, signed in only
  - a tray window with live stats (requests and tokens today, success rate, the last model used) and the local API key
- **Done:** the desktop tests and the packaged app's smoke test pass.

### P6-11 [ ] Keys (review: key export)

- **Read:** 06-crypto; 07-clients; 14-decisions (ADR-046, ADR-047).
- **Make:**
  - **Health:** per provider and key, a health dot and the time of the last check (a model-list call), plus "Check all"
  - **Managing keys:**
    - several keys per provider, rotated
    - import from an env file or JSON
    - export to a file the user picks, after a warning
    - keyless providers
    - monthly request and token caps per key
  - **The local API key** for apps: show, copy, rotate
  - **Where:** in the desktop app, on the website (checks through the server's list call), and in the CLI (`codefree keys add|list|test|import|export|cap`)
- **Done:** tests cover each action, and the export is written only where the user picked.

### P6-12 [ ] Models: availability, health, scores, strategies and chains

- **Read:** 04-gateway (strategy, health); 14-decisions (ADR-048, ADR-050).
- **Make:**
  - **The free models table:**
    - provider, size class, context, tools and vision
    - reliability, speed, intelligence and score from the device's gateway
    - limits and today's use
    - filters and sorting
  - **Availability and health** of each free model of each connected provider, per key:
    - **Available** when the provider's model list for that key includes it (P6-05), or **Not listed** when it doesn't (a region, a plan or a removed model), with the time of the last list
    - **Health:** healthy, untested, resting until a time (rate-limited or cooling down), failing (with the last error), or off (Manual)
    - success rate, average latency, time to first token and today's requests
    - **Test** in the desktop app, the CLI and VS Code: one short request from the device, which uses a little free quota
    - **On the website:** health from the devices' last daily totals (P6-07), with their date, and no Test button, since the server never makes an AI call (R1)
  - **Routing controls:**
    - the strategy picker: balanced, quality, speed, reliability, or custom weights
    - fallback chains: create, rename, reorder
  - **Budget:** the month's free-token budget across connected providers
  - **A detail page per model**
  - **On the website:** the parts that don't need a device (scores show "measured on your devices")
- **Done:** browser and desktop tests cover the table, every availability and health state, Test, the picker, a chain and the budget.

### P6-13 [ ] Playground

- **Read:** 07-clients (desktop chat).
- **Make:**
  - the desktop app's chat grows into a playground, also in VS Code
  - **Settings:** model picker (Auto, a chain or a model), system prompt, temperature, top-p, max tokens, stop, seed, JSON mode, tools on or off
  - **Attachments:** images (downscaled in the app) and text files (inlined)
  - **Streaming**, with the model that answered, its latency and its tokens shown on each reply
  - history kept on the device
- **Done:** desktop tests run each setting against a scripted model.

### P6-14 [ ] Agents in one click

- **Read:** 07-clients (agents); `apps/cli/src/setup`.
- **Make:**
  - `codefree setup <tool>` for about 20 coding tools: each backs up the tool's config and merges into it, with `--dry-run` and undo
  - an Agents page that shows each tool as installed or connected, with a Connect button
  - a setup page per tool on the website
- **Done:** CLI tests write and undo each tool's config in a temporary home, and desktop tests connect one tool.

### P6-15 [ ] Analytics and logs

- **Read:** 14-decisions (ADR-051); 04-gateway (health).
- **Make:**
  - **The device's request log**, kept 90 days:
    - time, tool, provider, model, status, tokens, latency, time to first token, the route taken, the error
    - prompt text only if the user turns it on, on that device
  - **Analytics:**
    - requests, success rate, tokens in and out, latency p50 and p95, time to first token
    - by provider, model and tool, over 24 hours, 7, 30 or 90 days
    - with charts
  - **Logs** with filters
  - **Where:** the website's analytics from synced totals, plus `codefree stats` and `codefree logs`
- **Done:** tests compute the numbers from recorded requests, and browser tests render the charts.

### P6-16 [ ] Gateway text surfaces

- **Read:** 04-gateway (surfaces).
- **Make:**
  - **Surfaces:** check and fill in each of these:
    - `/v1/chat/completions`, `/v1/responses`, `/v1/completions`, `/v1/messages`
    - Gemini-style `/v1beta` (generate, stream, count tokens, models)
    - opt-in Ollama-style `/api/chat`, `/api/generate`, `/api/tags`, `/api/show` and `/api/embed`
  - **Tools and outputs:** tool calls rescued from plain text, and structured outputs passed through per provider.
  - **Routing header:** a response header naming the provider and model that answered.
- **Done:** replay tests per surface with recorded fixtures.

### P6-17 [ ] Embeddings and media

- **Read:** 04-gateway (surfaces); 14-decisions (ADR-029, ADR-050).
- **Make:**
  - **Surfaces,** routed across free providers that serve them:
    - `/v1/embeddings`
    - `/v1/images/generations`
    - `/v1/audio/speech` and `/v1/audio/transcriptions`
    - `/v1/videos/generations`, with queued jobs turned into a finished file
  - the free list covers media models
  - Images, Audio, Video and Embeddings pages in the desktop app
- **Done:** replay tests per surface, and desktop tests per page.

### P6-18 [ ] Routing extras

- **Read:** 04-gateway (routing, health).
- **Make:**
  - one entry per model served by several providers, failing over only within that model
  - sticky sessions (a conversation stays on one model for 30 minutes)
  - an optional handoff note when a conversation must switch models
  - rate limits learned per key from provider headers
  - monthly caps per key enforced
- **Done:** router unit tests for each.

### P6-19 [ ] Multi-model answer

- **Read:** 04-gateway (profiles).
- **Make:**
  - a virtual model, named in the task, that sends a prompt to several free models at once, then has a judge model merge the drafts
  - limits and timeouts
- **Done:** tests with scripted models cover the merge, a slow panel member and a failed judge.

### P6-20 [ ] Prompt compression and response cache

- **Read:** 04-gateway.
- **Make:**
  - **Prompt compression (opt-in):** drops repeats, trims tool output, compacts JSON and drops stale context. If it fails, the request goes through unchanged.
  - **Response cache (opt-in):** on the device.
- **Done:** unit tests show the savings, the unchanged pass-through on failure, and cache hits.

### P6-21 [ ] Web search

- **Read:** 04-gateway (tools).
- **Make:**
  - a search tool for the playground and agents, through free search providers the user connects with keys like any provider
  - a Search page
- **Done:** replay tests.

### P6-22 [ ] CLI and terminal dashboard

- **Read:** 07-clients (CLI).
- **Make:**
  - CLI commands for everything above
  - a full-screen terminal dashboard with Models, Keys, Usage and Logs, in the design system's colors
- **Done:** CLI tests, and snapshot tests of the dashboard.

### P6-23 [ ] VS Code on the new design

- **Read:** 07-clients (VS Code).
- **Make:** the panel on the design system, with providers and keys, models and modes, usage and analytics, the playground and agents.
- **Done:** extension tests.

### P6-24 [ ] MCP tools

- **Read:** 14-decisions (ADR-027, ADR-030).
- **Make:**
  - **New read-only tools** in `codefree.*`: models (free, with scores), health, usage and routing.
  - **Changes** to the mode or strategy, after the user approves.
  - **An ask tool** that routes a prompt through the local gateway.
- **Done:** MCP tests.

### P6-25 [ ] Config file and settings export

- **Read:** 07-clients (CLI); 14-decisions (ADR-042).
- **Make:**
  - **A config file** the CLI applies on start, for servers and CI: providers to expect, the mode, chains and preferences, with keys from environment variables.
  - **Export and import** of the settings document as JSON, without keys.
- **Done:** tests cover both.

### P6-26 [ ] LAN access (review)

- **Read:** 10-security (gateway); 04-gateway (server).
- **Make:** opt-in serving of the gateway to other devices on the local network, with its own token and a Host allowlist. It's off by default and shown in the tray.
- **Done:** gateway tests show it's off by default and that a LAN request without the token is refused.

### P6-27 [ ] Capacity check

- **Read:** 09-hosting (budget, headroom); 14-decisions (ADR-044).
- **Make:**
  - the budget test adds model syncs, refreshes and the fuller usage
  - the headroom plan and doc/09 updated
- **Done:** every simulated day stays within the budget, with 30% headroom at 10,000 daily users.

### P6-28 [ ] Gate G

- **Done:**
  - Every Gate G check passes.
  - The maintainer reviews P6-04, P6-05, P6-08 (CSP), P6-11 (key export) and P6-26.
  - STATUS.md says Phase 6 is done.
