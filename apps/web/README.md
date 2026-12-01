# @codefree/web

The website (ADR-040): the static landing, download and setup pages (`src/site.ts`), the registry site, and the signed-in dashboard (providers and keys, models, usage, profiles, tools, devices, settings), which the desktop app also shows, with its chat. It runs no AI.

- `src/app`: the state everything reads (the session, the settings document, usage) and the routes.
- `src/lib`: API calls, sign-in, the settings and usage calls, the signed catalog (cached in IndexedDB), the desktop bridge, Markdown.
- `src/pages`, `src/components`: the pages and the small UI kit.
- `vite.config.ts`: the build, which also writes `dist/_headers` (the CSP).

`pnpm --filter @codefree/web dev` serves it with `/api` proxied to a local API on port 8787.
