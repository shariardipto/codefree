# @codefree/cli

The `codefree` command (doc/07-clients.md). Runs on Bun; `src/main.ts` is the binary entry.

| Module | Does |
| --- | --- |
| `cli.ts` | Parse, dispatch, map errors to exit codes (0 ok, 1 error, 2 usage, 3 sign-in or unlock, 4 quota or paused) |
| `commands/` | account (login, logout, whoami, unlock, lock), data (providers, models, profiles, tokens, usage, sync), run (chat, gateway, doctor) |
| `items.ts` | Encrypted sync items and the readable projection |
| `gateway-runtime.ts` | The local gateway over the client database |
| `secrets.ts` | OS keychain, or a user-only file |
| `api.ts` | Discovery and the hosted API |

Tests run on Node with injected services: two simulated machines against the real API in-process. CI runs them on Windows, macOS and Linux.
