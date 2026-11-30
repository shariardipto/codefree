# 01 Overview

Codefree lets users connect their own AI provider keys once and use them from any tool on any device. AI traffic runs on the device, and hosting costs $0.

## Surfaces

| Surface | Purpose | Runs on |
| --- | --- | --- |
| Web app | Account hub (providers, keys, profiles, devices, setup, settings) and the Playground | Browser. Files are served by the API Worker |
| CLI `codefree` | Sign-in, providers, chat, tool setup, local gateway, coding agent (P2) | User's computer |
| Local gateway | OpenAI, Responses and Anthropic endpoint on `127.0.0.1:4141`, with routing and failover | Inside the CLI |
| VS Code extension (P2) | Agent panel, diffs, undo | Editor |
| External agents | Claude Code, Codex, Cline, Continue, Aider and any OpenAI-compatible tool, connected with `codefree setup <tool>` | User's computer |
| ACP editors and desktop app (P3) | Zed and JetBrains through ACP. Desktop is an Electron app with the web UI and the gateway | User's computer |
| Codefree API | Sign-in, devices, encrypted sync. Serves the web files and the catalog | Cloudflare Worker (Free plan) |

## Goals (the targets each gate checks)

| # | Goal | Check |
| --- | --- | --- |
| G1 | Connect once | A key added on device A can be used on device B within 10 s |
| G2 | Any tool | `setup` works for Claude Code, Codex, Cline, Continue and Aider, and `setup generic` for any other tool (MVP) |
| G3 | Any provider | 60 providers at MVP, 150+ in Phase 3, with a nightly probe that disables dead ones. Any OpenAI-compatible URL. Ollama and LM Studio |
| G4 | Private | No plaintext keys, prompts or replies reach the servers |
| G5 | Free | $0 hosting for about 4,600 daily users with 30% headroom on every free limit (the ceiling is about 6,600; ADR-036) |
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
- hosted usage dashboards (usage stays local: `codefree usage`)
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
