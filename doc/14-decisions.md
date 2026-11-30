# 14 Decisions

All entries were accepted on 2026-11-28 unless noted otherwise. Don't reopen one without the maintainer. To change a decision, add a new row that supersedes it.

| ID | Decision | Why |
| --- | --- | --- |
| ADR-001 | A new monorepo with its own design and code. Other projects are studied for ideas only, never copied (13-engineering.md). Revised 2026-11-29 | Codefree's own identity, one license, and freedom to improve every algorithm |
| ADR-002 | Users bring their own keys, and a key serves only its owner | Provider terms. No inference cost |
| ADR-003 | Local-first. Only the web app needs an account | Keeps working offline or when the quota runs out |
| ADR-004 | No hosted gateway. AI traffic goes from the device to the provider | Cost, privacy, and the Workers limit of 10 ms CPU |
| ADR-005 | Apache-2.0 for code, CC0 for the registry. Keep MIT notices | Patent grant. MIT was considered and rejected |
| ADR-006 | Cloudflare Workers Free only, at $0. Supersedes Postgres, Valkey, KMS and container hosting | The maintainer requires it, and the hosted workload is tiny. Going past about 6,600 daily users needs a new decision |
| ADR-007 | A `*.workers.dev` address, with discovery through `ops/endpoints.json` | There's no domain. Discovery lets the API move without breaking clients |
| ADR-008 | SQLite everywhere (D1, a file, IndexedDB), through Drizzle | Free, one dialect. Use batch() because D1 has no interactive transactions. Shard across up to 10 D1 databases |
| ADR-009 | Sign-in with Google and GitHub only. Cloudflare comes once there's a domain | No email service and no passwords. Users are prompted to link both providers |
| ADR-010 | End-to-end sync in the MVP: the vault key is wrapped by the passphrase and by the recovery key. Supersedes the server-side vault | The server never needs plaintext, so a breach is safe. If both secrets are lost and no device is unlocked, the user re-enters their keys |
| ADR-011 | The web app is the account hub plus the Playground. The Playground calls browser-enabled providers directly. Supersedes the web Chat and Code views and the relay | No heavy traffic goes through the server |
| ADR-012 | SyncHub DO sockets for the CLI, desktop and IDE. The web app pulls on load and on focus | Request budget |
| ADR-013 | No hosted sync of chat history | D1's 500 MB limit. Chat sync may come in P4 |
| ADR-014 | Device sessions are opaque and checked on every request, with 60-day idle expiry. Supersedes 1-hour access tokens plus 90-day refresh tokens | Instant revoke, and no refresh requests |
| ADR-015 | Codefree builds its own coding agent behind AgentEngine (P2). Revised 2026-11-29 | An independent product. The interface keeps the engine replaceable |
| ADR-016 | No dates. Phases are gated by tests | AI agents do the building |
| ADR-017 | Supabase was rejected | Free tier allows 200 live connections and pauses after 7 days. About $35–45 a month at our target. No device grant. Heavy to self-host. Adds a second data layer and client lock-in |
| ADR-018 | A VPS primary with Cloudflare failover, and Vercel for the web app, were rejected | The maintainer has no VPS. Failover risks split-brain. With no domain, cookies become cross-site. Vercel's free plan is non-commercial |
| ADR-019 | Backups use D1 Time Travel plus an `age`-encrypted export to a private GitHub repo, not R2 | R2 may require a payment method |
| ADR-020 | Our own signed catalog, served as a static asset with a GitHub mirror. Never a third-party paid feed | Downloads are free and unlimited |
| ADR-021 | The API lives at `https://codefree.shariardipto.workers.dev`, on the maintainer's existing Cloudflare account, which also hosts the maintainer's other projects (2026-11-29). Closes Q8 | No setup, and renaming the account would break those projects. Trade-off: the free daily limits are shared with those projects. If they get tight, move to a dedicated account; ops/endpoints.json lets clients follow |
| ADR-022 | The code lives at `github.com/shariardipto/codefree` (2026-11-29) | Discovery (`ops/endpoints.json` via raw.githubusercontent.com) and the catalog mirror read from it, so it must be public before clients ship |
| ADR-026 | The request budget's D1 target is 100 rows read per active user per day, not 20 (2026-11-30). Maintainer to confirm | Every authenticated request reads at least the session, user and device rows, so 20 a day can't hold for about 10 requests. The free plan's 5M reads a day at 100 rows per user covers about 50,000 daily users, far above the about 6,600 that the Worker request limit allows, so D1 reads never bind first. Measured days use 70 to 82 |
| ADR-025 | The web CSP adds `'wasm-unsafe-eval'` to script-src, plus `object-src 'none'` and an empty `trusted-types` (2026-11-29). It is delivered through a static `_headers` file that the Docker server also reads | Argon2id runs as WebAssembly in the browser (doc/06). `'wasm-unsafe-eval'` allows WebAssembly compilation only, never JS eval. `_headers` keeps static files off Worker routes (doc/09) and gives both hosts one policy |
| ADR-024 | The catalog format (2026-11-29). `catalog.json` is compact JSON, `{format: 1, generated_at, providers}` sorted by id, with each manifest's fields plus model facts. `catalog.json.sig` is a detached base64url Ed25519 signature of the exact served bytes. Clients trust a built-in list of public keys, so a rotation lists two | Verifying exact bytes needs no canonical JSON. A key list gives rotation without key ids. Format bumps let old clients refuse what they can't read |
| ADR-023 | Rate limits (answers Q4, 2026-11-29). Pulls and bootstraps get a per-user burst limit of 20 a minute from the Workers rate-limit binding (windows of 10 or 60 s, counted per location, approximate), replacing "240 an hour". Exact counts only where no extra write is needed: sign-ups per IP per day in `rate_counter` (keyed by an HMAC, never the raw IP), and pushes per hour on the `sync_counter` row each push already writes | A D1 counter on every read would spend the free daily write allowance on reads. The binding is free and needs no storage |
