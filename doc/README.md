# Codefree docs

These docs are the source of truth for the design. Agents: start at `../AGENTS.md`, which sends you to the right file.

| File | Covers |
| --- | --- |
| 01-overview.md | Surfaces, goals, non-goals, constraints |
| 02-architecture.md | Components, flows, who sees what, portability |
| 03-stack.md | Technologies and the rules they impose |
| 04-gateway.md | Local gateway, adapters, manifests, catalog, profiles, external tools |
| 05-accounts-sync.md | Sign-in, sessions, scopes, the settings document and when clients read it, quotas |
| 06-crypto.md | Server and device keys, formats, the credential lifecycle |
| 07-clients.md | Website and dashboard, CLI, VS Code, ACP, desktop, UX rules |
| 08-data-api.md | Server and client tables, API endpoints, errors |
| 09-hosting.md | Cloudflare setup, limits, request budget, discovery, CI/CD, self-hosting |
| 10-security.md | Threats, CSP, code rules |
| 11-roadmap.md | Phases and gates |
| 12-repo.md | Layout, package rules, tests, licensing |
| 13-engineering.md | Engineering principles, coding standards and algorithm choices |
| 14-decisions.md | Decision log |
| 15-open-questions.md | Open questions and risks |
| 16-operations.md | Backups, monitoring, runbooks |
| 17-build-plan.md | Ordered tasks with what to read, what to make, and when each is done. Progress lives in ../STATUS.md |
| glossary.md | Terms |


## Writing rules (keep the docs cheap for agents)

- Put each fact in one place. Refer to it by file name instead of repeating it.
- Use facts, tables and numbered steps. Reasons belong only in 14-decisions.md.
- Keep each file under about 1,500 tokens. Split a file rather than let it grow.
- `AGENTS.md` loads in every session, so keep it under about 800 tokens.
