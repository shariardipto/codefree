# @codefree/sync

End-to-end-encrypted sync (REVIEW REQUIRED). Spec: `doc/05-accounts-sync.md`.

| Module | Does |
| --- | --- |
| `wire.ts` | The wire format: items, pull, push, live messages (Zod) |
| `conflict.ts` | `newerThan`: last write wins, a tie goes to the higher device id |
| `server/` (`@codefree/sync/server`) | `pullChanges` and `pushItems`: one atomic batch, last-write-wins inside the upsert, quotas |
| `client/engine.ts` | `SyncEngine`: pull pages, push the outbox, merge, reset and restore cases, backoff, debounce, live messages |
| `client/http.ts` | `HttpSyncTransport`: the API over fetch, with responses validated |
| `client/live.ts` | `LiveClient`: one socket, reconnect with backoff, a sync on every open |
| `client/memory-store.ts` | `MemorySyncStore`: the reference store |

Exported from `src/index.ts` and `src/server/index.ts` only.
