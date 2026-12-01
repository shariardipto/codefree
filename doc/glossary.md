# Glossary

| Term | Meaning |
| --- | --- |
| ACP | Agent Client Protocol: how Zed, JetBrains and Neovim talk to agents (`codefree acp`, P3) |
| Dashboard | The website's signed-in pages (and the desktop app's): providers and keys, models, usage, profiles, tools, devices, settings |
| Adapter | Turns a canonical request into one provider protocol, and translates the reply back. Tiers: declarative, protocol, special |
| AgentEngine | Interface to the coding agent. Codefree's own implementation (P2) |
| Bootstrap | The single `GET /api/v1/bootstrap` call an app makes on start |
| Canonical request | Internal superset format that every client format translates to and from |
| Catalog | Signed list of providers and models, built nightly from `registry/` and models.dev |
| `cfk_` token | Local gateway token for one tool and one profile. Machine-only |
| Connection | A user's link to a catalog provider or a custom endpoint |
| Credential | A connection's API key: sealed on the server under `KEY_ENCRYPTION_KEY`, and on each device under its local master key |
| Device | One signed-in app instance (browser, CLI, VS Code, desktop) |
| Device grant | RFC 8628 sign-in, used by `codefree login` |
| Discovery | Clients reading the API address from `ops/endpoints.json` |
| Gate | The automated suite plus a demo that ends a phase |
| Item | One value sealed at rest on a device under its local master key: `{kind, schema_version, data}` (06-crypto.md) |
| Local gateway | The CLI's OpenAI/Anthropic-compatible server on 127.0.0.1:4141 |
| Local mode | Using the CLI and gateway without an account |
| Manifest | One YAML file per provider in `registry/providers/` |
| Pass-through | Proxying a request untranslated when its format matches the provider's |
| Profile | A named model setup (ordered models, pinned or auto, strategy, filters), exposed to tools as `codefree/<name>` |
| Request budget | 7 or fewer hosted requests per active user per day, on average (09-hosting.md; ADR-044) |
| HealthStore | What the gateway learned about each route: fading outcomes, latency, usage and cooldowns |
| Static assets | Worker files that are free, unlimited and outside the budget |
| KEY_ENCRYPTION_KEY | The Worker secret that seals provider keys on the server (ADR-041; 06-crypto.md) |
| Local master key | 32 random bytes per machine, in the keychain, that seal the CLI's copy of keys at rest |
| Settings document | Each account's one JSON document of connections, profiles, aliases, MCP servers and preferences, with a version every write must match (ADR-042) |
