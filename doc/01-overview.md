# 01 Overview

Codefree lets users connect their own AI provider keys once and use them from any tool on any device. AI traffic runs on the device, and hosting costs $0.

## Surfaces

| Surface | Purpose | Runs on |
| --- | --- | --- |
| Website | Landing, downloads and setup for every client, plus the dashboard: providers and keys, models, usage, profile and settings. No AI (ADR-040; Phase 5) | Browser. Static files served by the API Worker |
| CLI `codefree` | Sign-in, providers, chat, tool setup, local gateway, coding agent (P2) | User's computer |
| Local gateway | OpenAI, Responses and Anthropic endpoint on `127.0.0.1:4141`, with routing and failover | Inside the CLI |
| VS Code extension (P2) | Agent panel, diffs, undo | Editor |
| External agents | Claude Code, Codex, Cline, Continue, Aider and any OpenAI-compatible tool, connected with `codefree setup <tool>` | User's computer |
| ACP editors and desktop app (P3) | Zed and JetBrains through ACP. Desktop is an Electron app with the account screens, a chat and the gateway | User's computer |
| Codefree API | Sign-in, devices, the settings document, encrypted keys and daily usage totals (Phase 5). Serves the website and the catalog | Cloudflare Worker (Free plan) |

## Goals (the targets each gate checks)

| # | Goal | Check |
| --- | --- | --- |
| G1 | Connect once | A key or model added on device A works on device B with no restart: B's gateway fetches the settings when a request needs them (ADR-042) |
| G2 | Any tool | `setup` works for Claude Code, Codex, Cline, Continue and Aider, and `setup generic` for any other tool (MVP) |
| G3 | Any provider | 60 providers at MVP, 150+ in Phase 3, with a nightly probe that disables dead ones. Any OpenAI-compatible URL. Ollama and LM Studio |
| G4 | Private | No prompts or replies reach the servers. Keys are stored encrypted, and only the user's own devices get them back (ADR-041) |
| G5 | Free | $0 hosting for about 10,000 daily users with 30% headroom on every free limit (the ceiling is about 14,000; ADR-044) |
| G6 | Works offline | CLI, IDE and agents keep working when the API is down or out of quota |
| G7 | Self-hostable | `docker compose up` |

## Non-goals (don't build these without a new decision)

- reselling or pooling keys, paid plans
- teams, shared profiles or a shared gateway (ADR-038)
- plugins that run code: plugins are manifests (ADR-038)
- a hosted gateway or proxy
- web chat or code views, relays, cloud sandboxes
- SSO or SAML; sign-in by email, password, one-time code, phone or passkey
- native mobile apps
- hosted chat-history sync
- AI in the website: it's a product page and account hub (ADR-040)
- per-request usage logs on the server: the dashboard gets daily totals (ADR-043)
- training or hosting models

## Constraints

| Constraint | Consequence |
| --- | --- |
| $0, no payment method | Workers Free only. No R2, VPS or paid plans |
| No domain | `*.workers.dev` plus a discovery file. No Cloudflare sign-in yet |
| 100,000 requests a day | Request budget (09-hosting.md) |
| 10 ms of CPU per request | No crypto or heavy work on the server |
| D1 limit of 500 MB per database | Sync quotas. Chats don't sync |
| One maintainer plus AI agents | Small packages, tests first, human review of security code |

Every part is Codefree's own design and code (13-engineering.md).
