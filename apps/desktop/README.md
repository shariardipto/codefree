# @codefree/desktop

Electron desktop app.

Spec: `doc/07-clients.md` (desktop); security: `doc/10-security.md` (desktop app).

Build with `pnpm --filter @codefree/desktop build`, run with `pnpm --filter @codefree/desktop exec electron .`. Tests start the app with its window hidden (`CODEFREE_DESKTOP_HIDDEN=1`) and a stand-in CLI (`CODEFREE_DESKTOP_CLI`).

## Public API

Exported from `src/index.ts` only.
