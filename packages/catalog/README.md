# @codefree/catalog

The signed catalog of providers and models: its format, how it is built and probed, and how clients load and check it.

Spec: `doc/04-gateway.md` (catalog), ADR-024. Public API: `src/index.ts`.

- `buildCatalog`, `serializeCatalog`: manifests + models.dev facts + probe results → `catalog.json`.
- `signCatalog`, `verifyCatalog`, `generateSigningKey`: detached Ed25519 (WebCrypto).
- `probeLiveness`, `probeToolCalling`: the nightly provider probe and the weekly tool-calling probe.
- `loadCatalog`: cache, daily refresh, mirror fallback; a copy that fails the signature check is never used.
- `CATALOG_PUBLIC_KEYS` (`src/keys.ts`): the keys clients trust.

The pipeline's commands are in `scripts/catalog.ts` (Bun): `pnpm --filter @codefree/catalog run catalog build|sign|verify|fetch|keygen|probe-tools`.
