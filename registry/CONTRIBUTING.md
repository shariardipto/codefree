# How to write a manifest

The registry is the list of providers, tools and MCP servers that Codefree knows. Each one is a small YAML file. Codefree's apps read these files to connect a person's own key to a provider, to point a coding tool at the local gateway, or to start an MCP server. The [registry site](https://codefree.shariardipto.workers.dev/registry/) shows every entry.

Everything here is released under [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/). By sending a manifest, you agree to release it under CC0 too.

| Kind | Folder | Schema |
| --- | --- | --- |
| Provider: an AI API used with a person's own key | `registry/providers/<id>.yaml` | `registry/schema/provider.schema.json` |
| Tool: a coding tool or editor `codefree setup` configures | `registry/tools/<id>.yaml` | `registry/schema/tool.schema.json` |
| MCP server: a server `codefree mcp add --from` starts | `registry/mcp/<id>.yaml` | `registry/schema/mcp.schema.json` |

## Add a provider

<!-- example: provider -->
```yaml
# SPDX-License-Identifier: CC0-1.0
# Example AI: an OpenAI-compatible API with a free tier.
id: example-ai
name: Example AI
protocol: openai-chat
base_url: https://api.example-ai.com/v1
auth: { type: bearer, key_url: https://example-ai.com/keys }
discovery: { type: openai-models }
free_tier: { rpm: 20, rpd: 1000, verified: 2026-12-01 }
terms_url: https://example-ai.com/terms
quirks: []
status: unverified
```

- **`id`:** lowercase letters, digits and dashes. The file is named after it.
- **`protocol`:** `openai-chat`, `openai-responses` or `anthropic-messages`: the API it speaks.
- **`base_url`:** https. Only a server on the person's own computer or network uses http, and says `local: true`.
- **`auth`:** `bearer` (an `Authorization: Bearer` key), `header` or `query` with the `name` of the header or parameter, or `none`. `key_url` is where people get a key.
- **`discovery`:** how to list its models: `openai-models` (`GET /models`), `anthropic-models`, or `none`.
- **`status`:** always `unverified`. A maintainer sets `verified` after trying it.
- **Leave out `browser`:** the nightly probe finds out whether a web page may call the API (CORS) and records it.

### Check the terms

The registry lists a provider only if its terms allow a person to use their own key in a third-party client. Read the terms before you send the manifest, and put the link in `terms_url`. Look for clauses that forbid other clients, automated access, or use from a browser. If you're not sure, say so in the pull request.

## Add a tool

A tool manifest says where the tool keeps its settings and what to set there. `codefree setup <id>` backs up the file and writes the values; values can use `{base_url}` (the local gateway's address), `{token}` (a token for this tool only), `{model}` and `{profile}`. `kind` is `json`, `toml` or `yaml` for a config file under `~/`, or `manual` when the person pastes the values into a settings screen. `launch` is optional: the command `codefree launch <id>` runs, with environment variables. See `registry/tools/aider.yaml` for one with both.

## Add an MCP server

An MCP server manifest gives the command that starts the server: a command on PATH (`npx`, `uvx`, `docker`) and its arguments. A path on one computer is written as `{home}/…`. `env` lists the settings the server reads, by name, with a description; mark the ones it can't run without as `required`, and keys as `secret`. Never put a value there. Check the server's source and license, and give them in `homepage` and `license` (an SPDX expression). See `registry/mcp/brave-search.yaml`.

## Check it

```sh
pnpm install
pnpm --filter @codefree/registry build:directory
pnpm --filter @codefree/registry test
```

The tests check every manifest against its schema and the rules above. To try one before it's merged, add it on your own computer: `codefree registry add registry/providers/<id>.yaml`.

## After it's merged

The nightly probe checks each provider and disables one that stops answering, until it answers again. The registry site and the apps pick up the change with the next release and deploy.
