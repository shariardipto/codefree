# 16 Operations

You don't need this for feature work. Read it when you build the ops workflows or handle an incident.

## Backups

| Layer | What | When | Kept |
| --- | --- | --- | --- |
| D1 Time Travel | Point-in-time restore | Continuous | 7 days |
| Nightly export | `wrangler d1 export codefree --remote`, gzipped, encrypted with `age` to the maintainer's public key, saved as a release asset in the private repo `codefree-backups` (workflow and setup in `ops/backup/`) | Daily (Actions in that repo) | Last 30 |
| Devices | Each signed-in CLI keeps a copy of its account's settings and keys (sealed), and keeps working on it | Always | Not applicable |

- **The `age` private key** stays offline, in a password manager and on paper.
- **`KEY_ENCRYPTION_KEY`** (ADR-041) is never in a backup: a backup opens no provider key without it. Keep a copy offline, apart from the `age` key, in a password manager. Restoring a backup needs both.
- **Quarterly restore drill:**
  1. Decrypt the latest export.
  2. Load it into the Docker build.
  3. Run `ops/restore/verify.ts`. It checks the tables, foreign keys and every settings document, and, with `KEY_ENCRYPTION_KEY`, opens a test account's keys.

  The steps and commands are in `ops/backup/README.md`. `ops/test/restore.test.ts` runs the same drill in CI on a database made through the API.

## Monitoring

- **uptime.yml:** every 30 min, calls `GET /api/v1/health`. Two failures a minute apart open a GitHub issue (label `uptime`), which emails the maintainer. The issue closes on recovery.
- **quota-watch.yml:** daily at 22:07 UTC, reads Cloudflare GraphQL Analytics for Worker requests, D1 reads, writes and storage, and DO requests (`ops/monitor/quota.ts`). It opens an issue (label `quota`), or comments on the open one, when any of them reaches 70% of its free limit: the line Gate D4's headroom plan stays under (doc/09, Headroom). A part the API doesn't return shows as unknown; check the GraphQL field names on the first run.
- **Workers Logs:** one line per request with the route, status, duration, a hash of the user ID, and the error code. Never log bodies, tokens or raw IPs. The free plan allows 200k events a day, kept for 3 days.
- **Inactivity:** GitHub disables scheduled workflows after 60 days without repo activity, so keep the repo active.

## Runbooks

| # | Situation | Action |
| --- | --- | --- |
| R1 | Daily limit hit | Clients keep working on their cached settings; changes fail until 00:00 UTC. Look for an abuser in the logs (R7). If it's real growth, tighten the client budgets. A paid plan needs a decision |
| R2 | Cloudflare outage | Do nothing. If it lasts more than 1 h, set `notice` in endpoints.json |
| R3 | Bad deploy | `wrangler rollback`. Fix a broken migration with a new forward migration |
| R3a | Set up or rotate the key-encryption key (ADR-041) | Set up: run `node -e "console.log('k1:'+require('node:crypto').randomBytes(32).toString('base64url'))"`, keep the output offline, then `wrangler secret put KEY_ENCRYPTION_KEY` and paste it. Rotate: make a `k2` the same way and set `k2:…,k1:…`; new keys use k2 and old ones still open. Drop k1 only after every stored key was written again under k2. If the secret leaks: rotate at once and ask users to replace their provider keys |
| R4 | Data loss within the last 7 days | `wrangler d1 time-travel info codefree`, then `wrangler d1 time-travel restore codefree --timestamp=<ISO>`. Changes made after that point are lost: a version that went back makes clients read the restored document, and users redo the lost changes |
| R5 | Older data loss, or the account is lost | See below |
| R6 | Leaked secret | See below |
| R7 | Abuse | Set `user.blocked_at`: the API returns forbidden and deletes the user's sessions. Add the IP hash to a short-term deny list. Write an audit_log entry |

**R5: older data loss, or the account is lost**

1. Decrypt the latest export.
2. Import it into D1 on a new Cloudflare account, or run it on a Docker host.
3. Update the OAuth redirects.
4. Update `api` in endpoints.json.

CLI sessions survive because they're in the database. Web users sign in again.

**R6: leaked secret.** Rotate whatever leaked:

- `BETTER_AUTH_SECRET`: web users must sign in again.
- OAuth client secrets.
- The Cloudflare API token.
- The catalog key:
  1. Run `pnpm --filter @codefree/catalog run catalog keygen --add --private-out <file outside the repo>`. It adds the new public key to `src/keys.ts`.
  2. Store the file as the `CATALOG_SIGNING_KEY` Actions secret, then delete it.
  3. Release clients that accept both keys.
  4. After one release, remove the old key from `src/keys.ts`.

  If the key leaked, remove the old key at once instead. Clients then keep their last good catalog until they update.

## Moving off Cloudflare

1. Take the latest export, or run `wrangler d1 export codefree --remote --output=codefree.sql`.
2. Run `sqlite3 codefree.db < codefree.sql`.
3. Run `deploy/docker/compose.yaml` with the same secrets, behind HTTPS.
4. Add the new OAuth callback URLs.
5. Update `api` in endpoints.json. Clients follow within 24 h, or within 10 min if the old host is down.
