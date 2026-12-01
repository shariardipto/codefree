# 09 Hosting

Hosting costs $0: Cloudflare Workers Free and free GitHub features only. There's no domain and no payment method. Backups, monitoring and runbooks are in 16-operations.md.

## What runs where

| Piece | Service |
| --- | --- |
| API | Worker `codefree` at `codefree.<subdomain>.workers.dev` |
| Web files (the website's landing, download and setup pages, the app at each of its routes), catalog, Privacy and Terms pages, the registry site (`/registry/`) | Static assets on the same Worker. These are free, unlimited and not counted as requests; `run_worker_first` covers only `/api/*` |
| Database | D1 `codefree` |
| Live pings | Durable Object class `SyncHub` (SQLite-backed) |
| Housekeeping | A daily Cron job purges tombstones, expired codes and old audit rows |
| Code, CI, releases, the GHCR image | Public GitHub repo |
| Discovery | `ops/endpoints.json` |

## Free limits

These come from Cloudflare's docs (November 2026). They reset at 00:00 UTC. Over a limit, operations fail. Nothing is billed.

| Resource | Free limit |
| --- | --- |
| Worker requests | 100,000 a day |
| CPU | 10 ms per request |
| Memory | 128 MB |
| Subrequests | 50 per request |
| Static assets | Unlimited |
| D1 reads | 5M rows a day |
| D1 writes | 100k rows a day |
| D1 storage | 500 MB per database, 5 GB total, 10 databases |
| D1 queries | 50 per invocation (a batch counts as 1) |
| D1 Time Travel | 7 days |
| DO requests | 100k a day. Incoming WebSocket messages count 1 per 20 |
| DO duration | 13,000 GB-s a day. Hibernated objects use none |
| DO storage | 5 GB |

## Request budget

> Phase 5 replaces this budget and the headroom below (ADR-044): 7 Worker requests, 60 D1 rows read and 5 written per active user a day, no Durable Object, about 10,000 daily users. P5-13 recalculates both sections; until then they describe Phase 4's system.

**Targets, averaged per active user per day:**

- at most 15 Worker requests
- at most 5 DO requests
- at most 100 D1 rows read (ADR-026)

At these targets the Worker request limit allows at most about 6,600 daily users. The target is about 4,600, which keeps 30% headroom on every free limit (see Headroom; ADR-036).

| Event | Worker requests | DO requests |
| --- | --- | --- |
| Web load (static) | 0 | 0 |
| Web start: bootstrap | 1 | 0 |
| Web focus pull (at most once per 5 min) | 1 | 0 |
| Push (2 s debounce, up to 50 items) | 1 | 1 |
| CLI or desktop start: bootstrap and socket | 2 | 1 |
| Desktop push, then the CLI's pull (one device: no ping) | 2 | 1 |
| Ping, then pull | 1 | 0 |
| Socket reconnect | 1 | 1 |
| Web sign-in | About 3 | 0 |
| CLI login (code, polls every 5 s, token) | About 5–10, once | 0 |
| Uptime monitor | 48 a day in total | 0 |

**Rules:**

- **Static paths:** static files and the catalog never go through Worker routes (`run_worker_first: ["/api/*"]`).
- **Start:** an app start makes one bootstrap call.
- **No polling:** no timers.
- **Pushes:** batched, and they don't pull first. The engine pulls only on a start, a focus pull, a ping or a `sync`, and the server's newest-wins rule settles conflicts.
- **Web start:** the bootstrap call's page of changes answers the first pull (`primeFirstPull` in packages/sync).
- **Measured** (`apps/api/test/budget.workerd.test.ts`, a simulated day running the real client sync code against the Worker in workerd), per user per day:

  | Day | Worker requests | DO requests | D1 rows read | D1 rows written |
  | --- | --- | --- | --- | --- |
  | Web only (two visits, focus pulls, six item changes) | 12 | 4 | 82 | 25 |
  | CLI plus web | 10 | 3 | 70 | 12 |
  | CLI plus desktop (the app on the CLI's session) | 10 | 3 | 82 | 11 |
  | CLI plus VS Code | 8 | 4 | 79 | 12 |

  Phase 4 adds no hosted request: the registry site is static files, and manifests added with `codefree registry add` stay on the device (Gate E4).

  Each item change writes 3 rows: the row and two index entries. A day may write up to 25; more fails the test, so a new write gets planned for. ACP and pairing make no hosted call at all (`apps/cli/test/agent-commands.test.ts` and `pair.test.ts`, signed in).
- **Sockets:** one per device, with protocol pings only.
- **Errors:** back off and honor Retry-After.
- **New hosted calls:** every one must be added to the table above and to `apps/api/test/budget.workerd.test.ts`. That test simulates a day for four user types (web only, CLI plus web, CLI plus desktop, CLI plus VS Code) and fails if any target is exceeded.

## Headroom (Gate D4; ADR-036)

At the target of about 4,600 daily users, the planned use of every daily free limit stays at or under 70%, the line quota-watch alerts at (`ops/monitor/headroom.ts`, checked by `ops/test/headroom.test.ts`):

| Free limit | Planned per user a day | At 4,600 users | Used |
| --- | --- | --- | --- |
| Worker requests | 15 (the budget) | 69,000 of 100,000 | 69% |
| DO requests | 5 (the budget) | 23,000 of 100,000 | 23% |
| D1 rows read | 100 (ADR-026) | 460,000 of 5M | 9% |
| D1 rows written | 15 on average, about 4 item changes (ADR-036) | 69,000 of 100,000 | 69% |
| D1 storage | 64 KB per account (the quota caps one at 256 KB) | about 288 MB of 500 MB | 58% |

- **Planning figures:** writes and storage are averages, not measurements: a heavy day writes 25 rows, and storage counts every account, not only the day's. quota-watch reports both daily, and alerts at 70%.
- **Not in the check:** the per-request limits (CPU, memory, subrequests, D1 queries per invocation) don't grow with users, and hibernated sockets use no DO duration.
- **At 6,600 users** Worker requests, D1 writes and storage would each pass 70%.

## Setup (once)

1. Create a Cloudflare account on the Free plan, with no card. Register its `workers.dev` subdomain (Workers & Pages asks on first visit). The API is then at `https://codefree.<subdomain>.workers.dev`. Treat the subdomain as permanent. Ours: `https://codefree.shariardipto.workers.dev` (ADR-021).
2. Run `wrangler d1 create codefree` and put the database ID in `deploy/wrangler.jsonc`.
3. Put that address in `BETTER_AUTH_URL` (`deploy/wrangler.jsonc`) and `DEFAULT_API_URL` (`packages/shared/src/endpoints.ts`).
4. Create the OAuth apps:
   - **Google:** a web client with redirect `https://<host>/api/auth/callback/google`. The consent screen links the Privacy and Terms pages. Scopes: `openid email profile`. It works on workers.dev in Testing mode (checked 2026-11-29), where only listed test users can sign in. Publish it before public use (Q1).
   - **GitHub:** an OAuth App with callback `https://<host>/api/auth/callback/github`.
5. Run `pnpm run deploy:worker`. It builds `apps/web`, applies the D1 migrations and deploys.
6. Set secrets with `pnpm --filter @codefree/api exec wrangler secret put <NAME> --config ../../deploy/wrangler.jsonc`: `BETTER_AUTH_SECRET` (32 random bytes, base64url), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `KEY_ENCRYPTION_KEY` (16-operations, R3a: keep a copy offline, apart from backups). Each one goes live at once.
7. Open the address and sign in with each provider (Gate A5).
8. From P1-15, CI on main runs the deploy and the migrations.

```jsonc
// deploy/wrangler.jsonc (check field names against the current Wrangler docs)
{
  "name": "codefree",
  "main": "../apps/api/src/entry.worker.ts",
  "compatibility_date": "<scaffold date>",
  "assets": {
    "directory": "../apps/web/dist",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"]
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "codefree",
      "database_id": "<id>",
      "migrations_dir": "../packages/db/migrations/server"
    }
  ],
  "durable_objects": { "bindings": [{ "name": "SYNC_HUB", "class_name": "SyncHub" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SyncHub"] }],
  "triggers": { "crons": ["17 3 * * *"] },
  "observability": { "enabled": true }
}
```

## Discovery (`ops/endpoints.json`, read from raw.githubusercontent.com)

```json
{
  "version": 1,
  "api": "https://codefree.<subdomain>.workers.dev",
  "catalog": "https://codefree.<subdomain>.workers.dev/catalog/v1/catalog.json",
  "catalog_mirror": "https://github.com/<org>/codefree/releases/download/catalog-latest/catalog.json",
  "min_client": "0.1.0",
  "notice": null
}
```

- **Who reads it:** the CLI, VS Code and desktop app.
- **When:** every 24 h, and right away after 10 minutes of API failures.
- **Fallback:** the last good copy, then the single constant in `packages/shared/src/endpoints.ts`.
- **`min_client`:** older clients ask the user to update.
- **`notice`:** shown to the user when set.
- **Web app:** needs no discovery, because it's on the same origin.

## CI/CD (`.github/workflows`)

| Workflow | Trigger | Does |
| --- | --- | --- |
| ci.yml | PR, push | Lint, typecheck, unit tests, API tests in workerd plus the same tests against the Docker build, Playwright, provider fixtures, budget test |
| deploy.yml | CI passing on main, or by hand | Fetch and check the last good catalog, build the web app with it, apply D1 migrations, `wrangler deploy`, health check. Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (without them it skips with a warning) |
| catalog.yml | Nightly, or by hand | Build the catalog, run probes (CORS, and the provider probe that disables a provider that fails), sign, update `catalog-latest`, deploy as static, record CORS changes in the manifests. Secrets: `CATALOG_SIGNING_KEY`; `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for the deploy (without them only the mirror is updated) |
| release.yml | Tag `v*` | See below |
| tool-probe.yml | Weekly (Monday), or by hand | The tool-calling probe (ADR-028) on the published catalog, with up to 5 models per provider. It uploads `tool-probes.json` to `catalog-latest`, and catalog.yml adds the results. Secrets: `PROBE_KEY_<PROVIDER>` (GROQ, CEREBRAS, GOOGLE_GEMINI, MISTRAL, OPENROUTER, GITHUB_MODELS, SAMBANOVA, NVIDIA, HUGGINGFACE, COHERE, CHUTES); a provider without one is skipped |
| uptime.yml, quota-watch.yml | Schedule | See 16-operations.md. They read `ops/endpoints.json` and `ops/monitor/quota.ts` |

**Every Worker deploy ships the catalog.** It is a static asset in `apps/web/dist/catalog/v1/`, so a deploy without it drops it. Before deploying by hand or in deploy.yml, run `pnpm --filter @codefree/catalog run catalog fetch --url <catalog_mirror> --out <repo>/apps/web/dist/catalog/v1`, which downloads and checks the last good copy.

**What release.yml does:**

1. Builds the CLI binaries for Windows, macOS and Linux on x64 and arm64, including glibc and musl builds.
2. Adds checksums, Sigstore signatures and an SBOM.
3. Publishes the CLI to:
   - GitHub Releases
   - npm, with provenance
   - the Homebrew tap, the Scoop bucket and winget
4. Publishes the VSIX to the Marketplace and Open VSX.
5. Pushes the Docker image to GHCR (`ghcr.io/<owner>/codefree-server`).
6. Builds the desktop app's installers on Windows, macOS and Linux, smoke-tests each packaged app, and attaches them to the GitHub release.

There are also `install.sh` and `install.ps1` scripts. Windows binaries are signed through SignPath once it approves the project (see Windows signing below). macOS builds are not notarized.

**How it's built:**

- **Trigger:** a tag `v<version>` builds and publishes. A manual run (`dry_run`, the default) builds every artifact and publishes nothing. The tag must match `apps/cli/package.json`, which is also where `codefree version` comes from.
- **Targets** (`apps/cli/release/targets.ts`):
  - `codefree-linux-x64`, `-linux-arm64`, `-linux-x64-musl` and `-linux-arm64-musl`
  - `codefree-darwin-x64` and `-darwin-arm64`
  - `codefree-windows-x64.exe` and `-windows-arm64.exe`

  They're built with `bun build --compile` (`pnpm --filter @codefree/cli build:binaries [--all]`).
- **Migrations:** the client migrations are embedded in the binary (`src/generated/migrations.ts`, from `pnpm --filter @codefree/cli embed-migrations`). At startup the binary writes them next to its database.
- **Artifacts:**
  - `SHA256SUMS`
  - an SPDX SBOM
  - Sigstore build-provenance attestations (`gh attestation verify <file> --repo shariardipto/codefree`)
  - the npm packages: `@codefree/cli` is a launcher with no install scripts, and it depends on one `@codefree/cli-<os>-<arch>[-musl]` package per target
  - the Homebrew formula, the Scoop manifest and the winget manifests (`Codefree.Codefree`), from `apps/cli/release/artifacts.ts`
  - the Docker image `ghcr.io/shariardipto/codefree-api`
  - the VS Code extension, `codefree-<version>.vsix`, with its own attestation. It's built by `pnpm --filter @codefree/vscode run package` (vsce, no dependencies: everything is bundled), at the CLI's version (`CODEFREE_VERSION`), so the extension downloads the CLI from the same release. It carries only the bundle, the panel's files, the listing README (`apps/vscode/MARKETPLACE.md`) and the license
  - the desktop app (the `desktop` job, one runner per system), at the CLI's version, each with its attestation: `codefree-desktop-<version>-windows-x64.exe` (NSIS, per user), `-macos-arm64.dmg` and `-macos-x64.dmg` (ad-hoc signed, not notarized), and `-linux-x64.AppImage` and `.tar.gz`. `apps/desktop/scripts/package.mjs` builds the app with electron-builder (`apps/desktop/electron-builder.yml`), puts that system's CLI binary from the build job in `resources/bin`, and ships the signed catalog when one is published. `apps/desktop/scripts/smoke.mjs` then starts the packaged app with `--smoke-test`: hidden, with a profile and a CLI home of its own, it must render the UI with the web CSP, run its CLI at the release's version, and have its Electron fuses as the config sets them (Gate D3). Linux runs it under xvfb
- **Installers:** `install.sh` and `install.ps1` (`apps/cli/install`) check the binary against `SHA256SUMS` before installing it.
- **Publishing needs:**
  - `NPM_TOKEN`, and the `@codefree` npm org
  - `HOMEBREW_TAP_TOKEN` for `<owner>/homebrew-codefree`
  - `SCOOP_BUCKET_TOKEN` for `<owner>/scoop-codefree`
  - `WINGET_TOKEN` for a fork of winget-pkgs
  - `VSCE_PAT` for the Visual Studio Marketplace (publisher `codefree`), and `OVSX_PAT` for Open VSX (namespace `codefree`). The VSIX is attached to the GitHub release either way

  Each step without its token is skipped with a warning.

**Windows signing (SignPath; Q9):**

- **What's signed:** `codefree-windows-x64.exe` and `-arm64.exe`, the desktop app's `codefree.exe`, and its installer `codefree-desktop-<version>-windows-x64.exe`. The CLI binaries are signed right after they're built, so the smoke test, the npm packages, the manifests, `SHA256SUMS` and the attestations all cover the signed files. The desktop app is packaged unpacked first (`package.mjs --dir-only`), its `codefree.exe` is signed, the installer is built from that folder (`--prepackaged`), and then the installer is signed.
- **How:** `signpath/github-action-submit-signing-request@v3` signs a workflow artifact and returns it. Tagged releases use the release-signing policy; dry runs use test-signing, so every run exercises the steps.
- **Until SignPath approves the project,** each signing step is skipped with a warning ("SignPath isn't set up yet"), and the files ship unsigned.
- **Setting it up (once, after approval):**
  1. In SignPath: the project `codefree`, linked to the predefined trusted build system "GitHub.com", with the policies `release-signing` and `test-signing`, and three artifact configurations (each artifact arrives as a ZIP):
     - `cli-windows`: `<zip-file><pe-file path="codefree-windows-x64.exe"><authenticode-sign/></pe-file><pe-file path="codefree-windows-arm64.exe"><authenticode-sign/></pe-file></zip-file>`
     - `desktop-app`: `<zip-file><pe-file path="codefree.exe"><authenticode-sign/></pe-file></zip-file>`
     - `desktop-installer`: `<zip-file><pe-file path="codefree-desktop-*.exe"><authenticode-sign/></pe-file></zip-file>`
  2. In GitHub: the secret `SIGNPATH_API_TOKEN` and the variable `SIGNPATH_ORGANIZATION_ID`. `SIGNPATH_PROJECT`, `SIGNPATH_RELEASE_POLICY` and `SIGNPATH_TEST_POLICY` are optional variables, for other slugs.
- **Verifying a signature** on Windows:
  - PowerShell: `Get-AuthenticodeSignature .\codefree-windows-x64.exe | Format-List Status, SignerCertificate`. `Status` must be `Valid`, and the signer is the certificate SignPath issued for Codefree.
  - Or right-click the file, Properties, Digital Signatures. With the Windows SDK: `signtool verify /pa /v <file>`.
  - The checksum and the attestation still apply: `SHA256SUMS` and `gh attestation verify <file> --repo shariardipto/codefree` are computed on the signed file.


## Self-hosting (Docker)

- **Image:** `ghcr.io/<org>/codefree-server`, built from `entry.node.ts`.
- **Runs with:** a SQLite file at `/data/codefree.db`, an in-process live hub and in-memory rate limits.
- **Started from:** `deploy/docker/compose.yaml`.
- **HTTPS:** through the user's own proxy. Set `CODEFREE_PROXY_IP_HEADER` (e.g. `x-forwarded-for`) to the header that proxy writes. Otherwise the socket address is the client IP.
- **Web app:** the container serves it too.
- **Clients connect with:** `codefree login --server <url>`.
