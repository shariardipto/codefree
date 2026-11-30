# 12 Repository and conventions

```
AGENTS.md  CLAUDE.md (imports AGENTS.md)  STATUS.md  doc/
apps/      api (Hono, entry.worker.ts, entry.node.ts, SyncHub) · web · cli · vscode (P2) · desktop (P3)
packages/  shared · canonical · adapters · gateway-core · catalog · crypto* · sync · auth* · db · platform · agent (P2) · sdk · ui
registry/  providers/ · tools/ · mcp/ · schema/ · CONTRIBUTING.md   (CC0)
ops/       endpoints.json · backup/ (the private repo's workflow) · restore/verify.ts · monitor/quota.ts   (@codefree/ops)
deploy/    wrangler.jsonc · docker/
specs/     design records for breaking changes
e2e/       gate suites
.github/   workflows/ · ISSUE_TEMPLATE/ (registry issue forms) · pull_request_template.md
```
\* needs maintainer review.

## Package rules

1. Apps import packages, never the reverse.
2. Runtime APIs (`cloudflare:workers`, `node:*`, `bun:*`) appear only in packages/platform/* and apps/*.
3. These packages must run in the browser, workerd, Bun and Node: shared, canonical, adapters, gateway-core, catalog, crypto, sync, sdk, ui. Run their tests in at least 2 runtimes.
4. Platform interfaces live in `packages/platform/src/index.ts`:

| Interface | Cloudflare | Node / Docker |
| --- | --- | --- |
| Database | D1 (drizzle d1) | SQLite (drizzle better-sqlite3) |
| LiveHub | SyncHub DO | In-process WebSocket hub (`NodeLiveHub`: takes upgrades on the HTTP server, `ws`) |
| RateLimiter | DO counter, or the rate-limit binding (15-open-questions.md Q4) | In-memory |
| Scheduler | Cron Triggers | Interval timer |
| Clock, Random | Date, getRandomValues | Same, and mockable |

5. The CLI uses bun:sqlite with the client schema.
6. Every package has a README.md (purpose, public API) and an AGENTS.md written from the template below.
7. The public API is exported only from `src/index.ts`. No deep imports.

**Package AGENTS.md template (keep it to 30 lines or fewer):**

```markdown
# <package> — <one-line purpose>

Spec: doc/<file>.md#<section> Public API: src/index.ts
Commands: pnpm --filter <package> test | lint | typecheck
Rules: <package-specific rules, ≤5>
Don't touch: <generated files, fixtures, vendored code>
Depends on: <packages> Used by: <packages>
```

## Code conventions

- **Style:** TypeScript strict and ESM. No `any`, no default exports. File names in kebab-case.
- **Validation:** Zod at every boundary (HTTP, files, manifests, item plaintext).
- **Errors:** typed errors whose `code` matches the API codes.
- **Side effects:** inject them (DB, clock, fetch).
- **Comments:** explain why, not what.
- **Dependencies:** justify any new runtime dependency in the PR. It must run in all of the package's target runtimes.

## Tests

| Level | Tool | Location |
| --- | --- | --- |
| Unit | Vitest | `*.test.ts` next to the code |
| Hosted API | vitest-pool-workers (workerd with local D1 and DO) | apps/api/test |
| Same API, Docker build | Vitest against entry.node.ts | apps/api/test (second project) |
| Adapters | Recorded HTTP (http-recorder) | packages/adapters/test/fixtures |
| Translators | Golden pairs | packages/canonical/test |
| Crypto | Shared test vectors | packages/crypto/test/vectors.json |
| Web | Playwright | apps/web/e2e |
| Gates | Playwright, 2 CLIs and a local workerd | e2e/ |
| Budget | Synthetic day | apps/api/test/budget.workerd.test.ts |

No live provider calls in CI. The maintainer records fixtures and scrubs keys and personal data before committing them.

## Commits and versions

- **Commits:** Conventional Commits, with DCO sign-off (`git commit -s`). No CLA.
- **Ownership:** CODEOWNERS per package.
- **Breaking changes:** a design record in `specs/` comes first for any breaking change to the API, sync, crypto or manifest format.
- **Versioning:** semver for sdk, canonical, gateway-core, adapters and the CLI. The hosted API is versioned in its path.

## Licensing

- **Code:** Apache-2.0, with `// SPDX-License-Identifier: Apache-2.0` at the top of each file.
- **Registry data:** CC0-1.0.
- **Third-party code:** none is copied in (13-engineering.md). Dependencies keep their own licenses. Vendored code, if ever needed, keeps its license notice in the file header.
- **Branding:** publish a Codefree trademark policy. Check each provider's brand rules before showing its logo.
