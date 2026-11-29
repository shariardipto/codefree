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

### P1-12 [ ] Web shell (review: CSP)

- **Read:** 07-clients (web app); 10-security (CSP); 06-crypto (setup, unlock).
- **Make:**
  - the app scaffold, replacing `apps/web/spike` and `scripts/build-spike.mjs`
  - CSP headers sent from apps/api
  - sign-in, vault setup and unlock
  - the IndexedDB store, the outbox and the offline banner
- **Done:** Playwright covers sign-in, vault setup and unlock.

### P1-13 [ ] Web pages

- **Read:** 07-clients (pages); 07-clients (UX rules).
- **Make:** Providers, Keys, Profiles, Devices (with `/device` and `/connect/vscode`), Settings, Setup, Privacy and Terms.
- **Done:** Playwright tests pass, and an axe check finds no serious violations.

### P1-14 [ ] Playground

- **Read:** 07-clients (Playground); 04-gateway (browser field).
- **Make:** direct calls through `packages/adapters`, copy as code, and history.
- **Done:** Playwright streams answers from 3 fixture providers (Gate B check 3).

### P1-15 [ ] Ops workflows

- **Read:** 09-hosting (CI/CD, discovery); 16-operations (backups, monitoring).
- **Make:**
  - `deploy.yml`, `uptime.yml`, `quota-watch.yml`
  - the in-process live hub for the Docker server (until then, self-hosted clients sync on start, on focus and after their own pushes)
  - `ops/endpoints.json`
  - `ops/backup` and `ops/restore/verify.ts`
  - a docs note on setting up the private backups repo
- **Done:** deploys from main work, and a restore drill passes locally.

### P1-16 [ ] Release pipeline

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

## Phases 2–4

The first task of each phase is to expand that phase's scope from 11-roadmap.md into tasks here, using the same format, before building.

- [ ] P2-00 Expand Phase 2 tasks.
- [ ] P3-00 Expand Phase 3 tasks.
- [ ] P4-00 Expand Phase 4 tasks.
