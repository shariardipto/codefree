# Glossary

| Term | Meaning |
| --- | --- |
| ACP | Agent Client Protocol: how Zed, JetBrains and Neovim talk to agents (`codefree acp`, P3) |
| Account hub | The web app's management pages: Providers, Keys, Profiles, Setup, Devices, Settings |
| Adapter | Turns a canonical request into one provider protocol, and translates the reply back. Tiers: declarative, protocol, special |
| AgentEngine | Interface to the coding agent. Codefree's own implementation (P2) |
| Bootstrap | The single `GET /api/v1/bootstrap` call an app makes on start |
| Canonical request | Internal superset format that every client format translates to and from |
| Catalog | Signed list of providers and models, built nightly from `registry/` and models.dev |
| `cfk_` token | Local gateway token for one tool and one profile. Machine-only |
| Connection | A user's link to a catalog provider or a custom endpoint |
| Credential | A connection's secret: an API key or an OAuth refresh token. Synced encrypted |
| Device | One signed-in app instance (browser, CLI, VS Code, desktop) |
| Device grant | RFC 8628 sign-in, used by `codefree login` |
| Discovery | Clients reading the API address from `ops/endpoints.json` |
| Gate | The automated suite plus a demo that ends a phase |
| Item | One encrypted sync unit. The server sees only its ID, rev, timestamps, size and ciphertext |
| Local gateway | The CLI's OpenAI/Anthropic-compatible server on 127.0.0.1:4141 |
| Local mode | Using the CLI and gateway without an account |
| Manifest | One YAML file per provider in `registry/providers/` |
| Outbox | Changes on a client that haven't been pushed yet |
| Pass-through | Proxying a request untranslated when its format matches the provider's |
| Profile | A named model setup (ordered models, pinned or auto, strategy, filters), exposed to tools as `codefree/<name>` |
| Recovery key | A 256-bit key, shown once, that can unlock the vault instead of the passphrase |
| Request budget | 15 or fewer hosted requests per active user per day (09-hosting.md) |
| rev | Per-user revision counter, incremented by the server on each write |
| HealthStore | What the gateway learned about each route: fading outcomes, latency, usage and cooldowns |
| Static assets | Worker files that are free, unlimited and outside the budget |
| SyncHub | Per-user Durable Object that pings that user's live devices |
| Tombstone | A deleted item, kept 30 days |
| Vault key | Per-account AES-256 key for items. Only on unlocked devices |
