# 03 Stack

Pin exact versions when scaffolding, using the latest stable release of each at that time.

| Layer | Choice |
| --- | --- |
| Language | TypeScript strict, ESM |
| Monorepo | pnpm workspaces + Turborepo |
| Hosted runtime | Cloudflare Workers Free. Compatibility date 2026-08-04 or later, so Node compatibility is on by default |
| Local runtime | Bun. The CLI is built with `bun build --compile`, one binary per OS |
| Self-hosting and tooling | Node 22 LTS |
| HTTP | Hono + @hono/zod-openapi. The OpenAPI spec and the SDK are generated from Zod |
| DB | D1 (hosted). A SQLite file in WAL mode: bun:sqlite in the CLI, better-sqlite3 in Docker. IndexedDB through idb or Dexie in the web app |
| ORM | Drizzle, SQLite dialect |
| Live updates | Durable Objects with WebSocket Hibernation. An in-process hub in Docker |
| Auth | Better Auth: google, github, the device-authorization plugin, bearer sessions. Its Drizzle adapter works on D1 and on better-sqlite3, and the device plugin runs on Workers with D1 (both checked in P0-11) |
| Crypto | WebCrypto AES-256-GCM. Argon2id through hash-wasm. Ed25519 for the catalog |
| Web | React 19, Vite, TanStack Router and Query, Tailwind 4, shadcn/ui |
| Agent | Codefree's own engine behind AgentEngine (P2) |
| IDE | VS Code extension (esbuild, webview) on the Marketplace and Open VSX |
| Desktop (P3) | Electron, packaged with electron-builder |
| Tests | Vitest, @cloudflare/vitest-pool-workers, Playwright, recorded HTTP fixtures |
| CI/CD | GitHub Actions, wrangler |
| Logs | Workers Logs. OpenTelemetry in the CLI, opt-in |
| Releases | Sigstore, npm provenance. Windows signing through SignPath (P3) |

Not used: Postgres, Supabase, Redis or Valkey, R2, KMS, Vercel, Express, Prisma. The reasons are in 14-decisions.md.

## Rules the stack imposes

1. Core packages use only fetch, Request and Response, WebCrypto, Web Streams, URL and TextEncoder. No `node:*` imports outside packages/platform/node and apps/cli.
2. D1 has no interactive transactions, so use `db.batch([...])`.
3. D1 limits:
   - rows up to 2 MB
   - up to 100 bound parameters per query
   - up to 50 queries per invocation on the Free plan

   Codefree's own item limit is 16 KB.
4. The Workers Free limits are 10 ms of CPU and 128 MB of memory:
   - No hashing, key derivation, crypto or large JSON work on the server.
   - Stream responses instead of buffering them.
5. In Workers, create DB and auth clients per request from `env`. Don't open connections at module scope.
