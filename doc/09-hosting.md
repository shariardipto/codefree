# 09 Hosting

Hosting costs $0: Cloudflare Workers Free and free GitHub features only. There's no domain and no payment method. Backups, monitoring and runbooks are in 16-operations.md.

## What runs where

| Piece | Service |
| --- | --- |
| API | Worker `codefree` at `codefree.<subdomain>.workers.dev` |
| Web files (the website's landing, download and setup pages, the app at each of its routes), catalog, Privacy and Terms pages, the registry site (`/registry/`) | Static assets on the same Worker. These are free, unlimited and not counted as requests; `run_worker_first` covers only `/api/*` |
| Database | D1 `codefree` |
| Housekeeping | A daily Cron job purges expired codes and sessions, old devices, audit rows and usage months |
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

## Request budget (ADR-044)

**Budget, averaged per active user per day:**

- at most 7 Worker requests
- at most 60 D1 rows read
- at most 5 D1 rows written
- no Durable Object requests (there is none: ADR-040)

At these, the Worker request limit allows about 14,000 daily users. The target is about 10,000, which keeps 30% headroom on every free limit (see Headroom).

| Event | Worker requests |
| --- | --- |
| Website pages, the dashboard's files, the catalog | 0 (static) |
| Dashboard start: the bootstrap call, then the settings | 2 |
| Dashboard focus (at most every 10 minutes) | 1 |
| A change to the settings, or a key | 1 each |
| The usage page | 1 |
| A CLI command that uses the settings (at most every 10 minutes; 304 when nothing changed) | 1 |
| The gateway: a model missing or a key refused (at most every 5 minutes), and every 6 hours while in use | 1 each |
| Usage upload, once a day per device | 1 |
| Desktop app | The dashboard's calls through the CLI, and the CLI's read after a change |
| VS Code | The CLI's calls |
| Web sign-in | About 3 |
| CLI login (code, polls every 5 s, token) | About 5–10, once |
| Uptime monitor | 48 a day in total |

**Rules:**

- **Static paths:** static files and the catalog never go through Worker routes (`run_worker_first: ["/api/*"]`).
- **Start:** an app start makes one bootstrap call.
- **No polling:** no timers, except the gateway's 6-hour read while it serves requests. No live server and no sockets.
- **Reads send the version they have:** an unchanged document is a 304 and a few rows.
- **Last seen:** a device session writes its last-seen time at most once a day.
- **Measured** (`apps/api/test/budget.workerd.test.ts`: a simulated day per client mix, making the clients' calls against the Worker in workerd), per user per day:

  | Day | Worker requests | D1 rows read | D1 rows written |
  | --- | --- | --- | --- |
  | Setup on the website: sign in, connect a provider with its key, pick a model | 5 | 25 | 8 |
  | Web only: a visit, the usage page, a change, a return | 5 | 30 | 2 |
  | CLI with the gateway in use all day | 4 | 26 | 3 |
  | CLI plus web | 6 | 56 | 6 |
  | CLI plus desktop (the app on the CLI's session) | 6 | 59 | 4 |
  | CLI plus VS Code | 4 | 43 | 4 |
  | **Average** | **5** | **40** | **4.5** |

  The days must average within the budget, and no day may pass 7 requests, 80 rows read or 10 written; more fails the test, so a new call, read or write gets planned for. A settings write is 2 rows (the row and its index), a key 4 (and the version), a usage upload 2. ACP and the agent make no hosted call (`apps/cli/test/agent-commands.test.ts`, signed in).
- **Errors:** a failed read keeps the cached settings, with no retry loop; 429s honor Retry-After.
- **New hosted calls:** every one must be added to the table above and to `apps/api/test/budget.workerd.test.ts`.

## Headroom (Gate D4; ADR-044)

At the target of about 10,000 daily users, the planned use of every daily free limit stays at or under 70%, the line quota-watch alerts at (`ops/monitor/headroom.ts`, checked by `ops/test/headroom.test.ts`):

| Free limit | Planned per user a day | At 10,000 users | Used |
| --- | --- | --- | --- |
| Worker requests | 7 (the budget; measured days average 5) | 70,000 of 100,000 | 70% |
| D1 rows read | 60 (the budget; measured days average 40) | 600,000 of 5M | 12% |
| D1 rows written | 5 (the budget; measured days average 4.5) | 50,000 of 100,000 | 50% |
| D1 storage | 16 KB per account (settings at most 8 KB, about 8 KB of usage, sign-in rows) | about 160 MB of 500 MB | 31% |
| Durable Object requests | 0 (there is none) | 0 | 0% |

- **Worker requests bind first:** at about 14,000 daily users they reach the free limit; writes reach 70% there, and storage stays under half (ADR-044).
- **Planning figures:** storage is an average, not a measurement, and it counts every account, not only the day's: one database holds about 20,000 typical accounts at 70%, and usage moves to a second database before that (ADR-044). quota-watch reports every limit daily and alerts at 70%; it still watches Durable Object requests, which the account's other projects may use (ADR-021).
- **Not in the check:** the per-request limits (CPU, memory, subrequests, D1 queries per invocation) don't grow with users.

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
  // v2 deleted the live pings' Durable Object class (ADR-040).
  "migrations": [
    { "tag": "v1", "new_sqlite_classes": ["SyncHub"] },
    { "tag": "v2", "deleted_classes": ["SyncHub"] }
  ],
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
| catalog.yml | Nightly, or by hand | Build the catalog, run the provider probe (a provider that fails is disabled), sign, update `catalog-latest`, deploy as static. Secrets: `CATALOG_SIGNING_KEY`; `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for the deploy (without them only the mirror is updated) |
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
