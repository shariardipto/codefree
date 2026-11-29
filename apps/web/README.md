# @codefree/web

The web app: sign-in, vault setup and unlock, and the account pages and Playground as they arrive (P1-13, P1-14).

- `src/app`: the state everything reads (session, vault, sync) and the routes behind the gate.
- `src/lib`: API calls, sign-in, the vault, IndexedDB and the vault key, sync, passphrase strength.
- `src/pages`, `src/components`: the pages and the small UI kit.
- `vite.config.ts`: the build, which also writes `dist/_headers` (the CSP).

`pnpm --filter @codefree/web dev` serves it with `/api` proxied to a local API on port 8787.
