# @codefree/vscode

The Codefree VS Code extension (id `codefree.codefree`). Spec: `doc/07-clients.md (VS Code)`.

Status: Phase 2. The shell is built (P2-06): sign-in, finding or downloading the CLI, `codefree serve --stdio`, and
the panel. The agent experience is P2-07.

- `pnpm --filter @codefree/vscode build` writes `dist/` (the extension as VS Code loads it).
- Debug: `code --extensionDevelopmentPath=apps/vscode/dist`.
- `pnpm --filter @codefree/vscode run package [--out <file.vsix>]` packs `dist/` as a VSIX (`CODEFREE_VERSION` sets the version).

## Public API

Exported from `src/index.ts` only: the parts that run without VS Code, for tests.
