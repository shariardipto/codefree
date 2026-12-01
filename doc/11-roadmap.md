# 11 Roadmap

There are no dates. Phase N+1 starts once gate N passes. A gate is an automated test suite, written before its phase starts, plus one demo on real accounts. The step-by-step tasks are in 17-build-plan.md.

## Phase 0: Foundations

- **Scaffold:** pnpm, Turborepo, TypeScript strict, lint, Vitest, CI, LICENSE.
- **canonical:** the schema plus translators for Chat, Responses and Messages.
- **gateway-core:** the router, route health and tool-call recovery.
- **adapters:** openai-compat, anthropic and responses, plus 20 manifests.
- **crypto:** vault key, Argon2id, items, test vectors.
- **Spike:**
  - Hono with Better Auth (Google, GitHub, device plugin), D1 and SyncHub, deployed to workers.dev.
  - The same app running in Docker on Node with SQLite.

**Gate A**

1. Router: the gateway-core tests pass: filters and their error messages, every strategy, exploration, failover, cooldowns, health persistence and tool-call recovery.
2. Translator golden tests pass for every Chat, Responses and Messages pair.
3. Crypto test vectors give identical results in Chromium, Bun and workerd.
4. One API test suite passes on both workerd and Docker.
5. Demo: Google and GitHub sign-in work on workers.dev. If Google refuses, record it in 15-open-questions.md and continue with GitHub only.

## Phase 1: MVP (connect keys once, use them from any tool on any machine)

- **Accounts:** sign-in, devices, device grant, scopes, quotas, rate limits, audit log.
- **Vault and sync:**
  - passphrase and recovery key
  - encrypted items
  - bootstrap, pull and push
  - SyncHub and the outbox
  - merge from local mode
- **Gateway:**
  - endpoints: chat/completions, responses, messages, models, embeddings
  - pinned and auto profiles, with failover
  - cfk tokens, usage log, route header
- **CLI:**
  - login, unlock, providers, models, profiles, chat, gateway, tokens, sync, doctor, usage
  - setup and launch for Claude Code, Codex, Cline, Continue and Aider, plus `setup generic`
- **Web:**
  - sign-in and vault
  - Providers, Keys, Profiles, Setup, Devices, Settings
  - the Playground (direct calls)
  - Privacy, Terms
- **Catalog:** about 60 providers with the browser flag, signed and rebuilt nightly.
- **Ops:** deploy, endpoints.json, backups, uptime, quota-watch, Docker image, budget test.

**Gate B**

1. End-to-end run:
   1. Sign in on the web, set a passphrase, and add Groq and Gemini keys (since Phase 5, no passphrase: ADR-041).
   2. On two CI machines, run `login`, `unlock`, `setup claude-code` and `setup codex` (since Phase 5, no passphrase or `unlock`: ADR-041).
   3. Both tools complete a request through the local gateway with no key re-entry.
2. A key added on machine A works on machine B within 10 s. Since Phase 5 (ADR-042): on B's first request that needs it, with no live server.
3. The Playground streams answers from 3 browser-enabled providers. Superseded by ADR-040: the website runs no AI (the chat is the desktop app's), and the gate checks it has none.
4. With the API stopped, both machines keep serving, and changes sync after it restarts. Since Phase 5: a settings change made while it's stopped says so and saves once it's back.
5. The budget test passes.
6. The maintainer reviews crypto, auth, the sync handlers, the gateway auth and the CSP.

## Phase 2: Coding

- **CLI agent commands:** `codefree code`, `run --json`, `serve --stdio`.
- **VS Code extension:** the panel, PKCE sign-in, the engine, diffs, undo and modes.
- **Gateway:** the `/mcp` endpoint and `/v1/embeddings`.
- **Catalog:** about 120 providers, with tool-calling probes and recovery.
- **Playground:** images.

**Gate C**

1. The same agent task succeeds from the terminal and from VS Code, using synced keys and a pinned profile. The task: make a failing test pass in a sample repo.
2. VS Code shows the diff, and Undo all restores the files.
3. The agent engine's contract tests (sessions, events, permissions) pass in the CLI and in VS Code.

## Phase 3: Hub at scale

- **Catalog:** 150+ providers, at least 120 of them cloud APIs that pass the nightly probe, with auto-disable (ADR-031).
- **Clients:** `codefree acp`, inline completions, the desktop app.
- **Playground:** routing through the gateway, and compare.
- **Media endpoints.**
- **SignPath** signing.

**Gate D**

1. At least 120 cloud providers pass the nightly probe, and every other listed one is disabled by it; a failing one is disabled within 24 h (ADR-031).
2. ACP works in Zed and in one JetBrains IDE. The ACP editor fixture proves it; the check in the editors by hand is deferred (ADR-037).
3. The desktop app runs on Windows, macOS and Linux.
4. At least 30% headroom remains on every free limit, at about 4,600 daily users (doc/09, Headroom; ADR-036). Since Phase 5: at about 10,000 (ADR-044).

## Phase 4: Platform

- **Community registry site:** a page for every provider, tool and MCP server in the registry, with each provider's nightly probe result. Static files on the same Worker, so it adds no requests.
- **Plugins, data only:** provider, tool and MCP server manifests that a user adds on their own device (`codefree registry add`), checked against the registry's schemas. Codefree runs nothing from a manifest without the user's approval on that device (ADR-038).
- **Chat export:** Playground chats move between devices in a file encrypted with a passphrase. Chats still don't sync (ADR-013). Dropped with the Playground (ADR-040, superseding ADR-039).
- **Not in Phase 4** (ADR-038): teams and shared profiles, and Cloudflare sign-in until there's a domain (ADR-009).

**Gate E**

1. The registry site lists every provider, tool and MCP server, with each provider's probe result, as static files the Worker never runs for, and passes the accessibility checks.
2. A manifest added with `codefree registry add` works: a provider in the gateway, a tool in `codefree setup`, an MCP server in `codefree mcp add`. Its commands and config files are approved on each device first. A manifest that fails its schema, or takes a catalog id, is refused with the reason.
3. A Playground chat exported on one device imports on another with its passphrase. A wrong passphrase or a changed file imports nothing. Superseded by ADR-040: there is no Playground and no export, so the gate checks that the website has no chat and the desktop app's chat stays on the device.
4. Phase 4 adds no hosted requests: Gate D4's headroom checks still pass.

## Phase 5: Simple (ADR-040 to ADR-044)

Sign in, pick a provider, paste a key, pick a model, use it. Nothing else.

- **Website:** a static landing, download and setup site, and a dashboard (providers and keys, models, usage, profile and settings). No AI.
- **No passphrase or vault:** keys are encrypted on the server under a Worker secret and go back only to the user's devices.
- **One settings document per user, no live server:** clients read it on start and focus and before a change; a gateway also reads it when a request needs something it doesn't have.
- **Every client manages itself:** the CLI, the desktop app (with its chat) and VS Code sign in, connect providers, pick models and show usage.
- **Usage:** daily totals per device, and remaining tokens where a provider reports them.
- **Removed:** the web Playground and compare, pairing, the browser CORS probe, the vault, passphrase and recovery flows, item sync and the Durable Object.

**Gate F**

1. In the CLI, the desktop app and VS Code: sign in, pick a provider, connect a key, pick a model, and use it, with no passphrase or other step.
2. A change made in one client (a provider, a key, a model, a setting) shows in another on its next start or focus, and a running gateway uses a newly added key or model on its first request, with no live server.
3. The website runs no AI: no Playground, no provider origins in its CSP, and its landing, download and setup pages are static files the Worker never runs for.
4. The dashboard shows connected providers, models, and daily usage totals, with remaining tokens where the provider reports them.
5. Keys in D1 and in backups are ciphertext; the website never receives a plaintext key; no log holds one.
6. At least 30% headroom on every free limit at about 10,000 daily users (ADR-044).

What was dropped is listed in the non-goals (01-overview.md) and in 14-decisions.md.

## Phase 6: Free (ADR-045 to ADR-052)

Sign in, connect a provider, and every free model it offers is ready on every client.

- **Free only:** a reviewed free list decides which models are free. Paid models stay hidden and are never a fallback. Codefree never turns on billing.
- **The server lists models:** saving a key lists the provider's models with it, and the free ones go into the settings document for every client.
- **Auto and Manual:** Auto, the default, uses every free model, best first. Manual follows the user's choices and order.
- **Sign-in everywhere:** every client needs an account, and everything syncs with it.
- **One design:** the website, desktop app, VS Code panel and terminal dashboard share one clean, minimal design system.
- **A local control center:** models with scores and strategies; keys with health checks; a playground; one-click agent setup; analytics and logs; every gateway surface (chat, responses, completions, messages, Gemini- and Ollama-style APIs, embeddings, images, speech, transcription, video); and the routing extras of ADR-050.
- **Later:** languages.

**Gate G**

1. Connecting a provider from any client shows its free models on every client after one sync, and no paid model appears anywhere. Each free model says whether it's a free model or a free plan, and a key whose reported limits are above the free plan's shows a warning. The gateway refuses a paid model, even by name, and never falls back to one.
2. Auto is the default and orders models by size class, then by score. In Manual, the gateway follows the user's on/off choices and order, and the mode and order sync between clients.
3. Signed out, no client does anything but sign in, help and version.
4. The website, the desktop app, the CLI and VS Code can each connect providers and keys, see and order free models, and show usage with success rate and latency. Their Models pages list every free model of each connected provider with its availability for the user's key and its health: live on the desktop app, CLI and VS Code, and from the devices' last daily totals on the website.
5. The desktop app's pages (Models, Keys, Playground, Agents, Analytics, Logs) work against scripted providers, and every listed agent connects in one click.
6. The gateway answers every surface in ADR-050 against scripted providers.
7. The server's model sync calls only model-list addresses with a key and never logs one. The budget holds: 7 or fewer requests per user per day, and 30% headroom at 10,000 daily users.
8. Every screen uses the shared design system and passes axe checks in light and dark modes.
