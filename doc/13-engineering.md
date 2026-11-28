# 13 Engineering principles

How Codefree code is designed and written. Read this before you design a module.

## Independence

- Codefree is its own implementation. You may study other projects to understand a concept (what a feature does, and why). Never copy their code, tests, file layout or identifiers.
- Dependencies come through package managers, under their own licenses. If code is ever vendored, it keeps its license notice in the file header, and the decision goes in 14-decisions.md.
- Code, tests and docs describe behaviour in Codefree's own terms. They don't name other projects.

## Design

- **Runtime-neutral core (R6):** `packages/*` use web-standard APIs. Runtime-specific code goes in `packages/platform/*` and `apps/*`.
- **Pure decisions, thin effects:** decide in pure functions over explicit inputs (`planRoute`), and keep I/O in a separate step (`runRoute`, adapters). Inject time and randomness (`now`, `random`), so tests are deterministic.
- **One vocabulary per concept:** for example, `FailureKind` lives in `@codefree/shared`. The adapters detect it, and the router reacts to it.
- **Policy as data:** behaviour that is tuned goes in one table (`FAILURE_POLICY`, `STRATEGY_WEIGHTS`), not in scattered conditionals.
- **Fail loudly:** errors name the exact gap (`NoRouteError`: "2 lack tool calling; 1 has too little context"). There are no silent downgrades.
- **Bounded parsing:** cap sizes, depths and loops whenever you read provider output or other untrusted input.
- **Secrets stay out of logs:** redact at the boundaries with `redactText`, `redactValue` and `cleanErrorMessage`.

## Code

- TypeScript strict. No `any` in `src`, named exports only, and `import type` for types.
- Names use Codefree's terms:
  - a **route** is one key serving one model
  - **health** is what traffic taught us about a route
  - a **strategy** is a set of weights
  - a **failure kind** is what went wrong
- Every file starts with the SPDX line, then 1–3 comment lines saying what the file is for and which doc specifies it.
- Comments explain why, not what.
- Each module does one job. `index.ts` re-exports only the public API.

## Tests

- Write tests first. They describe behaviour, not implementation.
- Every runtime-neutral package runs in Node and in workerd (`vitest.neutral.ts`).
- Keep tests deterministic: use seeded randomness (see `packages/gateway-core/test/seeded.ts`) and fixed clocks.
- Never call providers live. Use recorded fixtures.

## Current algorithm choices

- **Routing:** each route gets four features between 0 and 1: quality, speed, reliability and headroom. A strategy weights them. Reliability is a Beta posterior over outcomes that fade with a 30-minute half-life. Sampling from it (Thompson sampling) keeps exploring new and recovering routes. Because outcomes fade, the router adapts to congestion without clock-based rules.
- **Failures:** one `FailureKind` list. A policy table maps each kind to a cooldown scope (route, key or none), a default wait, and whether it counts against reliability. Provider-requested waits are honoured for up to 24 h.
- **Tool calls written as text:** recovered only when they name a declared tool and have object arguments. While streaming, only text that could turn out to be a call is held back.
