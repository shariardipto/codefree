# @codefree/db

Drizzle schemas and migrations (doc/08-data-api.md).

| Path | Contents |
| --- | --- |
| `src/server/` | Server schema (D1 or a SQLite file), `rate_counter` helpers, `runAtomic` |
| `migrations/server/` | Server migrations (additive only) |
| `src/client/` (`@codefree/db/client`) | Client schema (SQLite) and its IndexedDB mirror (`openClientIdb`) |
| `migrations/client/` | Client migrations (additive only) |

Generate: `gen:auth`, `gen:migration` (server), `gen:migration:client`. Tests: server on SQLite and D1, client on better-sqlite3, bun:sqlite (`test:bun`) and IndexedDB in Chromium.
