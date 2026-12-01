# Backups (doc/16-operations.md)

Nightly encrypted D1 exports run in a separate **private** repository, so a leak of this public repo's Actions
can't reach them. This folder holds that repository's workflow and the steps to set it up.

## Set up the backups repo (once)

1. **Make the age key, offline.** On a trusted machine: `age-keygen -o codefree-backup.key`. It prints the public
   key (`age1…`). Store the key file in a password manager and on paper, then delete it from the machine.
2. **Create the private repo** `codefree-backups` under the same owner as `codefree`.
3. **Add a repository variable** `AGE_RECIPIENT` with the public key. It isn't secret.
4. **Make a Cloudflare API token** limited to this account and to D1 (the export needs D1 edit access). Add it as
   the repository secret `CLOUDFLARE_API_TOKEN`, and the account id as `CLOUDFLARE_ACCOUNT_ID`.
5. **Copy `backup.yml`** from this folder to `.github/workflows/backup.yml` in `codefree-backups`, and push.
6. **Run it once by hand** (Actions → backup → Run workflow). A release `backup-<date>` should appear with the
   encrypted export and its checksum. It keeps the last 30.

GitHub stops scheduled workflows after 60 days without activity in a repo. The backups repo gets a release every
night, which keeps it active.

## Restore drill (every quarter), and real restores

1. Download the latest release's `.age` file and check it: `sha256sum -c codefree-<date>.sql.gz.age.sha256`.
2. Decrypt: `age -d -i codefree-backup.key codefree-<date>.sql.gz.age | gunzip > codefree.sql`.
3. Load it: `sqlite3 restored.db < codefree.sql`. This is the Docker server's database format, so the same file
   also runs a Docker host (`CODEFREE_DB=restored.db`).
4. Check it:
   `RESTORE_KEY_ENCRYPTION_KEY=… pnpm --filter @codefree/ops verify-restore --db restored.db --email <test account>`.
   It checks integrity, foreign keys, the tables and every settings document, and opens the test account's keys with
   the Worker's `KEY_ENCRYPTION_KEY` (the offline copy). Keep a test account with a few providers connected.

`ops/test/restore.test.ts` runs the same drill on every CI run, with a database made through the real API.
