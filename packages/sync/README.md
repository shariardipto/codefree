# @codefree/sync

The settings document every client shares (ADR-042), and the format the CLI seals values in at rest (REVIEW
REQUIRED). Spec: `doc/05-accounts-sync.md`, `doc/06-crypto.md`.

| Module | Does |
| --- | --- |
| `settings.ts` | The settings document: its schema, the 8 KB cap, changes as data (`applyChange`), and `updateSettings`, which re-reads and re-applies after a version conflict |
| `items.ts` | `encryptItemData` and `decryptItemData`: one value sealed under the local master key, bound to its user, id and key version |

Exported from `src/index.ts` only.
