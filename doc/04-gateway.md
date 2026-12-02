# 04 Gateway and providers

The gateway runs inside the CLI on `127.0.0.1:4141` (change the port with `--port`). There is no hosted gateway, and no web page calls it (ADR-040): the desktop app's chat reaches it through the app's main process.

## Endpoints

| Path | Format | Clients |
| --- | --- | --- |
| `/v1/messages`, `/v1/messages/count_tokens` | Anthropic Messages | Claude Code (its base URL is the gateway root) |
| `/v1/responses` | OpenAI Responses | Codex |
| `/v1/chat/completions` | OpenAI Chat | Most tools |
| `/v1/models` | OpenAI | All tools. Profiles are listed as models, e.g. `codefree/coding` |
| `/v1/embeddings` | OpenAI | Tools that index code. Embedding models only (see Embeddings) |
| `/v1/images/generations`, `/v1/audio/speech`, `/v1/audio/transcriptions` | OpenAI | Apps that make images, speak or transcribe. Media models only (see Media) |
| `/v1/completions` | OpenAI completions, fill-in-the-middle | Inline completions. Models that fill in the middle only (see Fill in the middle) |
| `/mcp` | MCP Streamable HTTP | MCP agents. Codefree's own tools plus the user's MCP servers, which must be approved on each device (see MCP) |
| `/local/*` | JSON | CLI control: `GET /local/status`, `POST /local/reload`, `GET /local/tokens`, `POST /local/tokens/revoke {id}`. Needs the local admin token, compared in constant time. The CLI calls `/local/reload` after every change it makes (`apps/cli/src/gateway-reload.ts`), so the gateway uses it at once |

Errors use the client's own wire format (OpenAI or Anthropic error objects).

**Server:** `createGateway` in `@codefree/gateway-core/server` is a fetch handler (`Request → Response`); the CLI binds it to 127.0.0.1. On every request it checks the Host allowlist (loopback names on the gateway's port), then the Origin (a request with one comes from a web page, and none may call the gateway: 403, and never a CORS answer), then the token, in that order. The token store, route resolver, usage sink and DNS lookup are injected. The usage sink gets one entry per call to a provider (ADR-051). A request's last entry adds the route taken and the status sent back, and every attempt is logged when all of them fail. Prompt text goes in only when the sink's `keepPrompts()` says so (doc/07-clients.md, analytics).

**Local tool tokens:**

- Format: `cfk_` followed by 32 random bytes in base64url.
- One token per tool and profile. Only its SHA-256 hash is stored, in local SQLite.
- Required on every request. Never synced.
- Managed with `codefree tokens list|revoke`.

## Pipeline

1. **Inbound translate:** convert the request to the canonical format (packages/canonical).
2. **Resolve:** the token identifies the tool. The model name resolves to a profile, an alias or a pinned model.
3. **Filter:** by tools, context size (estimated), vision, JSON schema and data policy.
4. **Route** (gateway-core):
   - Pick a model and key.
   - On a 429 or 5xx, retry the next candidate, up to the profile's limit (default 8, max 20).
   - Apply cooldowns and honor Retry-After.
   - Never fall back below the context size the request needs.
5. **Outbound adapter:** the key is decrypted in memory for this call only.
6. **Stream back:**
   - Unbuffered, with a keep-alive comment every 15 s.
   - The header `X-Codefree-Route` lists the provider, model and any fallbacks.
7. **Usage:** one row per attempt in local SQLite (tokens, cost, latency, error class). No prompt text unless logging is on.

**Pass-through:** when the client's format matches the provider's protocol, the request goes through the canonical form with its unmodelled fields kept (`extra`), so nothing is lost and there is one code path.

**Streaming:** the first event is read inside the routing attempt, so a provider that fails before its first byte still fails over. After that, events are pushed as they arrive, with a keep-alive comment after every 15 s of silence. If the client disconnects, the provider call is aborted.

**Route header:** `X-Codefree-Route: provider/model; fallbacks=provider/model,…`.

**Canonical schema:** a superset that covers:

- content parts (text, image, audio, file)
- tool definitions, tool calls and results
- reasoning blocks and their signatures
- cache hints and citations
- usage (input, output, cached, reasoning)

Each format pair has golden tests.

## Adapter tiers

| Tier | Covers | Form |
| --- | --- | --- |
| Declarative | OpenAI-compatible APIs, aggregators, local servers | Manifest only |
| Protocol (about 12) | Anthropic, Responses, Gemini, Vertex, Bedrock Converse, Azure OpenAI, Cohere, Mistral, xAI and others | One module per protocol |
| Special | Copilot, Claude Agent SDK, keyless and media-only providers | Code plus a manifest |

Adapters use fetch and Web Streams only.

## Manifest (`registry/providers/<id>.yaml`; schema in `registry/schema/provider.schema.json`)

```yaml
id: example-ai
name: Example AI
protocol: openai-chat # adapter module
base_url: https://api.example.ai/v1
auth: { type: bearer, key_url: https://example.ai/keys } # bearer|header|query|oauth-pkce|device|none
discovery: { type: openai-models }
models_source: models.dev
free_tier: { rpm: 20, rpd: 500, verified: 2026-11-01 }
data_policy: { trains_on_inputs: false, retention_days: 30, source: https://example.ai/privacy }
terms_url: https://example.ai/terms
quirks: [no_parallel_tool_calls]
embedding_models: [{ id: example-embed, dimensions: 1024, context_window: 8192 }]
fim: { style: mistral, models: [example-code] } # suffix | mistral | deepseek; no models: all of them
media_models: [{ id: example-image, kind: image }] # image | speech | transcription
```

`models_dev_id` names the provider at models.dev when its id there differs from ours. `embedding_models` lists the provider's embedding models with their vector size, because models.dev doesn't (ADR-029). Each manifest stays `status: unverified` until a maintainer or a probe confirms it against the live API.

## Catalog

**Sources**, merged so the latest value wins per field:

1. Manifests.
2. models.dev, for pricing, context size and capabilities. It is fetched at build time and only facts are kept, so its data is never bundled as is.
3. Live discovery on each connection, when it's added and every 12 h. New models are marked "discovered". Models missing for 7 days are retired.

The build keeps only facts from models.dev: context size, output limit, tools, vision, reasoning, open weights and prices (USD per million tokens). Two facts come from elsewhere: embedding models and their dimensions from the manifests (ADR-029), and `tool_calling` from the weekly probe. When models.dev can't be reached, the last good catalog's model lists are used.

**The nightly provider probe** (`probeLiveness` in `packages/catalog`, run by catalog.yml with `--probe`):

- It sends no key. It asks each cloud provider for its model list, or, without one, sends an empty request (to `/embeddings` for embedding-only providers). Local servers and URLs with placeholders aren't probed.
- **Pass:** 401, 403 or 429, whatever the body (the API wants a key or wants you to slow down). 400, 405, 415 or 422 with a JSON error. A JSON model list (200 on GET), or 200 to the empty request (POST). When the model list is a 404 (some APIs hide it without a key), the chat or embeddings endpoint is asked instead.
- **Fail:** a 404 on both, a redirect (the API moved; the detail names where), a server error, HTML where the API should be, or no answer within 15 s. A failure is tried once more before it counts.
- The result goes in the provider's `probe: {ok, checked, detail, since}`. A provider that fails is disabled in that night's catalog, and `since` keeps the night the failing began. It's enabled again the first night it passes, so a failing provider is disabled within 24 h (Gate D1.2). The build log lists the disabled ones.
- **Clients:** the gateway skips a disabled provider's routes (from the catalog cached on the machine). The web Providers page hides disabled providers from the catalog and puts a notice on a connection to one. `codefree providers list` and `doctor` say which connections are disabled.

**Format** (`packages/catalog`, ADR-024): `{format: 1, generated_at, providers: [manifest fields + models]}`, as compact JSON with providers and models sorted by id. `catalog.json.sig` holds the base64url Ed25519 signature of the exact bytes served. Clients drop fields they don't know.

**Pipeline** (nightly `catalog.yml`; commands in `packages/catalog/scripts/catalog.ts`, run on Bun):

1. Build `catalog.json` from the manifests, models.dev and the last good catalog.
2. Run the probes.
3. Sign it with Ed25519 (`CATALOG_SIGNING_KEY`). The step fails if the key doesn't match a built-in public key.
4. Mirror it to the GitHub Release `catalog-latest`.
5. Deploy it as the static asset `/catalog/v1/catalog.json` plus `.sig`.

**Clients** (`loadCatalog`):

- They check the signature against the built-in keys (`CATALOG_PUBLIC_KEYS`), cache the catalog, and refresh it at most once a day, with `If-None-Match`.
- The order is the server's static copy, then the catalog the discovery file names, then the mirror.
- A copy that fails the check is never used, even from the cache. The last good copy stays, and the problem is reported (`bad_signature`).
- The CLI gives new models the catalog's facts. A model the catalog doesn't know gets 128k context and tools, marked as assumed. `codefree catalog --refresh` updates those later.

Never depend on a third-party catalog feed.

**The free list** (ADR-045, ADR-046): `registry/free/<provider>.yaml`, checked against `FreeRuleSchema` in `packages/catalog`. Each file holds one rule per provider, written from the provider's own pages, with those pages (`source`) and the date (`checked`). Its fields:

- `kind`: `model` (a separate free model or a zero price, never billed) or `plan` (billed once billing is on, so it needs a `billing_note`).
- `rule`: `all`; `zero-price` (input and output priced 0 in the provider's own list); or `named` (`ids`, where `*` matches anything and case doesn't count). Ids in `exclude` are never free.
- `sizes` (frontier, large, medium, small) by id. Without one, the size comes from the parameter count in the id: frontier from 300B, large from 70B, medium from 20B, small below. Without a count, medium.
- `limits` and `model_limits`.
- `limit_headers`: the response headers that report the key's limits, for the paid-plan warning.
- `keyless` and `note`.

The build copies the rule to the provider's `free` and marks each free model `free: model|plan` with its `size`. Named ids that no list has yet are added. A model without `free` is paid or unknown: it stays in the data, hidden. A free model priced above zero is never free.

**The nightly free-model probe** (`probe-free`, run by catalog.yml) sends one short request per free model with the maintainer's free keys (`PROBE_KEY_<PROVIDER>`). It checks at most 10 models per provider a night, those checked longest ago first.

- A "needs a paid plan" answer records `free_check: {status: paid}`, which hides the model until a later probe gets an answer. Such an answer is a 402, or a refusal that asks for payment, billing or an upgrade (`needsPaidPlan` in `packages/adapters`).
- Rate limits, bad keys and server errors record nothing.

The list, checked on 2026-12-02, covers 40 providers:

- **First-party APIs and hosts:** Google Gemini (with each model's free limits from AI Studio's rate-limit page), Groq, OpenRouter, Cloudflare Workers AI, Cohere (trial keys), NVIDIA (trial), OVHcloud (without a key), Kilo Gateway (without a key), Z.ai, Zhipu, SiliconFlow (China), Typhoon, SEA-LION, Aion Labs, Plugsky, FreeInference, Logfare and Zro.
- **Relays,** which resell other providers' models and whose free offer is their own, so each note says so: OrcaRouter, UnoRouter, Routeway, NaraRouter, AnyAPI, LLMTR, BazaarLink, xKiro, Experiential Labs, Septor Labs, BlockRun, Api.Airforce, BlazeAPI, Kenari, KiosAPI, onomeo, FreeModel, Lucidity Composite, DreamPrompting, Waterfall, Meldport and cheapllm.shop.

A free list matched by pattern (`*:free`, `*-free`, `free/*`) fills in once the server lists that provider's models with a key.

These were left out after reading their pages:

- **No longer free:** GitHub Models (retired on 2026-07-30); Mistral (its free mode includes no API use); Cerebras (only a 30-day trial credit, given after adding a payment method); IteraCompute (its free promotion ended).
- **No free allowance, or only a trial, a top-up or a one-time credit:** Ollama Cloud, LongCat, LLM7, CLOD, Speka, AINative, PowerTokens, Router9, Baidu Qianfan, ModelScope and Puter.
- **Free models not identifiable on their pages:** Requesty, Electron Hub, TokenReply and Volcengine Ark.
- **Sites that couldn't be read:** NavyAI, B.AI, Agnes AI, APINex, AMD Radeon Cloud, Gizmo, SimpleLLM, Nabh, BeatAPI and LLM.kiwi.
- **Not an API:** NovAI.
- **Waiting for the media task (P6-17):** the speech providers Cartesia, FreeTTS, Speechify and Free.ai.

**Tool-calling probes** (P2, ADR-028): once a week, each model gets one tool-calling request with the maintainer's free-tier keys (Actions secrets). The catalog records `verified`, `broken` or `recovered`.

## Profiles

**Auto and Manual** (ADR-048; `resolveMode` in `packages/gateway-core`): tools are set up with the default profile, `codefree/coding` unless the settings name another. Without a profile of that name, it follows the model mode, as does `codefree/auto`:

- **Auto,** the default, uses every free model of every connected provider. It ranks them by the free list's size class (frontier, large, medium, small), then by the balanced score.
- **Manual** uses the models the user turned on, in the user's order, with the ordered strategy.

`codefree models mode auto|manual`, `enable`, `disable` and `order` change it. Setting the mode removes a pinned profile of the default name, so the mode applies.

| Mode | Behavior | Default for |
| --- | --- | --- |
| pinned | One model plus explicit fallbacks. Sticky for the whole agent session | Coding agents |
| auto | A strategy (balanced, quality, speed, reliability, or custom weights) scores each route on quality, speed, reliability and headroom, exploring by Thompson sampling. `ordered` keeps the profile order | Chat, the desktop app's chat |

- **Filters always apply:** context size, tools, vision, budget and data policy. A provider the nightly probe disabled is skipped too, and an error names it ("is disabled by the nightly probe"). "Private" means no provider that trains on inputs.
- **Route health:** the `HealthStore` interface (fading outcomes, latency, usage windows, cooldowns). Kept in memory, with a periodic SQLite snapshot.
- **No silent downgrade:** if no allowed model fits, return an error that names the gap.
- **Resolving a name** (`resolveName` in gateway-core), in this order:
  1. `codefree/<profile>` or a profile name
  2. an alias: an exact name first, then the most specific `*` pattern (e.g. `*sonnet*`)
  3. a model enabled on any connection, or `provider/model` for one provider's copy

  Anything else is `not_found`, with the available profiles and aliases listed.
- **Expansion:** every (connection, key) that serves a listed model becomes a route. A pinned entry may name one connection.
- **Policies:**
  - Pinned: the `ordered` strategy without exploration, so an agent session keeps its model.
  - Auto: the profile's strategy (default `balanced`) with exploration, over its pool. An empty pool means every enabled model.
- **Errors name the fix:** "Profile 'keyless' has no usable model: none of gpt-x is enabled on a connection with a key." An alias that points nowhere is reported as such.

## Custom and local endpoints

- Any OpenAI-compatible URL can be added. Its models come from `/models`.
- Auto-detected local servers: Ollama on 11434, LM Studio on 1234, llama.cpp on 8080, vLLM on 8000.
- Custom and local endpoints, like every provider, are called from the user's machine through the gateway.
- `url-guard` rules:
  - Block metadata IPs (169.254.169.254, fd00:ec2::254).
  - Allow private and loopback addresses only if the user added them.
  - Re-check the resolved IP at connect time.

## External agents (`registry/tools/`)

| Tool | Protocol | Base URL | Config |
| --- | --- | --- | --- |
| Claude Code | Anthropic | `http://127.0.0.1:4141` | `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` in `~/.claude/settings.json`, or through `launch` |
| Codex | Responses | `…/v1` | `[model_providers.codefree]` in `~/.codex/config.toml`, with `wire_api = "responses"` |
| Cline, Roo, Kilo | Chat | `…/v1` | Their OpenAI-compatible settings |
| Continue, Aider, Goose, Crush, Qwen Code | Chat | `…/v1` | The tool's config file |
| Cursor | Chat | `…/v1` | Custom base URL. Cursor supports it only partly |
| Any other tool | Chat | `…/v1` | `setup generic` prints the URL, a token and a sample request |

- **Tool manifests:** `registry/tools/<id>.yaml` (schema in `registry/schema/tool.schema.json`) say where a tool's config lives and what to set, with `{base_url}`, `{token}`, `{model}` and `{profile}`. The config kinds are:
  - `json`: dotted paths are merged (Claude Code)
  - `toml`: top-level keys, plus whole tables replaced (Codex)
  - `yaml`: keys, plus one list entry found by `match` keys, with comments kept (Continue, Aider)
  - `manual`: values to paste, for tools that keep settings inside the editor (Cline)

  The CLI's writers change only what Codefree owns.
- **`setup <tool> [--profile <name>]`:**
  1. Picks the profile (`--profile`, else the first profile, else `coding`).
  2. Mints a `cfk_` token. It replaces that tool's previous token for the profile; the old one is revoked.
  3. Backs up the tool's config to `<file>.codefree-backup-<time>`.
  4. Writes the new config. A new file is created with mode 0600. `--dry-run` shows a line diff, and writes and mints nothing.
  5. Adds the tool's model aliases to the settings, so every device has them.

  In a terminal it then offers to autostart the gateway (`--autostart` does it without asking). `setup generic` prints the URL, a token and a sample request.
- **`gateway autostart [--off]`:** a launchd agent (`~/Library/LaunchAgents/dev.codefree.gateway.plist`), a systemd user unit (`codefree-gateway.service`), or a Task Scheduler task that runs at log-on. `--dry-run` shows the plan.
- **`launch <tool> [-- args]`:** writes nothing. It needs the gateway running, and passes a 12-hour token through the environment (Codex also gets `-c` provider overrides). Editor-hosted tools can only be set up.
- **Model aliases:** for tools that send Claude model names. Claude Code's manifest aliases `*sonnet*`, `*opus*` and `*haiku*` to the chosen profile.

## Embeddings

- **Request and reply:** OpenAI's shape: `input` as a string, a list of strings, or token arrays (up to 2,048), plus `dimensions` and `encoding_format`.
  - OpenAI SDKs ask for `base64` by default. The provider is asked for what the client asked for. If it answers in the other form, the gateway converts (float32, little-endian).
- **Providers:** the OpenAI protocols serve `POST {base}/embeddings` (`embed` in `packages/adapters`). Anthropic has no embeddings API.
- **Routing:** by profile, alias or `provider/model`, like chat. An embeddings request fits only embedding models, and a chat request never goes to one. When nothing fits, the error says so ("1 is not an embedding model").
- **Facts:** the catalog marks embedding models with `embedding` and `dimensions`. A connection's model entries carry them (ADR-029). `codefree providers add <id> --embedding <model>` marks a model the catalog doesn't know, such as one on a local server.

## Media

- **Endpoints:** `/v1/images/generations` and `/v1/audio/speech` take JSON. `/v1/audio/transcriptions` takes a multipart form with the audio `file`, up to 25 MB.
- **Passing through:** the request goes to the provider as the client sent it, with the provider's own model id (`sendMedia` in `packages/adapters`). The answer comes back as it came: JSON, audio bytes with their content type, or text.
- **Which models:** `media_models` in the manifest, each with its kind (OpenAI's image, speech and transcription models; Groq's Whisper). The CLI takes them from the provider directory it carries.
- **Routing:** a media request fits only media models of its kind, and a chat or completions request never goes to a media model. When nothing fits, the error says so ("2 don't make images", "1 is a media model").
- **Not yet:** image edits and variations, translations, and media-only providers with their own APIs (the special adapter tier).

## Fill in the middle

- **Request and reply:** OpenAI's completions shape: `prompt` (one string) and `suffix`, with `max_tokens`, `temperature`, `top_p` and `stop`. A client that sets `stream` gets the whole answer as one event, then `[DONE]`: FIM answers are short.
- **Provider styles** (the manifest's `fim.style`; `fillInMiddle` in `packages/adapters`):
  - `suffix`: `POST {base}/completions` with `suffix` (Ollama).
  - `mistral`: `POST {base}/fim/completions`, answered like a chat completion (Codestral).
  - `deepseek`: `POST {origin}/beta/completions` with `suffix`.
- **Which models:** `fim.models` in the manifest, or every model of the provider when it's absent. The CLI takes them from the provider directory it carries, so this works offline. Custom endpoints don't fill in the middle yet.
- **Routing:** a completions request fits only those models. When none fits, the error says so ("1 can't fill in the middle").

## MCP (ADR-027, ADR-030)

- **Endpoint:** `POST /mcp`, MCP Streamable HTTP. Each request gets one JSON reply; notifications get 202. There's no server-sent stream (GET answers 405) and no session id. Protocol versions 2025-11-25, 2025-06-18 and 2025-03-26.
- **Access:** the same Host and Origin checks as every route, then a tool token with the `mcp` scope (`codefree mcp token`). A token with only `gateway` can't use `/mcp`, and an `mcp` token can't call models.
- **Tools** are named `<server>.<tool>`:
  - `codefree.profiles`, `codefree.models` and `codefree.usage`: read only, from this machine's data. No keys or prompts.
  - The user's servers (`mcp_servers` in the settings document): `codefree mcp add <name> [--env NAME=value] -- <command> [args...]`.
  - From the registry: `codefree mcp add <name> --from <id> [--env NAME=value] [-- args...]` takes the command and arguments from an MCP server manifest (`registry/mcp/<id>.yaml`, schema in `registry/schema/mcp.schema.json`), adds the user's arguments after them, and asks for each env value the manifest marks required (non-interactively: `--env`). A manifest names env values, never holds them. The result is an ordinary config: approved where it was added, and on each other machine by `mcp approve`.
- **No machine paths in synced configs:** the command must be on PATH. Paths in arguments and env values are written as `{home}` or `{env:NAME}`, filled in on each machine at start. `add` refuses absolute paths.
- **Approval per device:** a server runs only on a device that approved its config. Approval stores a SHA-256 fingerprint of the command, the arguments and the env exactly as synced. Adding a server approves it on that machine; others run `codefree mcp approve <name>`, which shows the command first. A changed config is stopped and waits for approval again.
- **Running:** a server starts on first use, over stdio, in the home folder, with this machine's environment minus `CODEFREE_*` plus the config's env. It restarts if it exits, and stops with the gateway or when its config changes or goes away. On Windows a `.cmd` launcher (npx) runs through cmd.exe, so arguments with cmd.exe syntax are refused.
- **Errors:** a tool that fails returns `isError` with the reason, so the model sees it. An unknown tool is a protocol error.

## Balances (Phase 5; ADR-043; `packages/adapters/src/balance.ts`)

What a provider says is left on the user's key, read by the device with that key, never by Codefree's server. Readers exist only for providers that publish an endpoint: OpenRouter (`GET {base}/credits`, dollars) and DeepSeek (`GET {origin}/user/balance`, its currency). For any other provider, or a failed call, the balance is unknown, not an error.

## Settings on demand (Phase 5; ADR-042; `apps/cli/src/gateway-runtime.ts`)

The gateway reads the account's settings when a request needs them, never while idle: when a model request gets a 404 (a model or profile it doesn't know) or a provider rejects the key (at most every 5 minutes), it reads them and, if they changed, retries the request once; and every 6 hours while it's in use, in the background. It also reads them when it starts. A change made on this machine reloads it directly (`/local/reload`).

## Plugins: manifests added on a device (ADR-038; `apps/cli/src/manifests.ts`)

Plugins are data: a provider, tool or MCP server manifest that the user adds on one device with `codefree registry add <file>` (YAML or JSON, up to 256 KB). Codefree runs no code from one without the user's approval on that device.

- **Checked:** against the registry's own schemas (`registry/schema`), by the kind it is: an MCP server has `command`, a tool has `config`, a provider has `auth`. Its id can't be one the registry or the catalog has (or `custom`, `generic`, `codefree`), so a manifest can't send a known provider's key to another URL. A provider uses `http://` only with `local: true`. A tool's config file must be inside the home folder (`~/…`, no `..`), and its launch command must be on PATH.
- **Kept:** in this device's database (`local_manifest`), never synced. Codefree never fetches one from a URL. `codefree registry list` shows them and whether each still passes; `remove <id>` takes one away. One that no longer passes (an older CLI let it in) is left out, and `doctor` says so.
- **Providers:** `codefree providers add <id>` connects one like a registry provider, with its protocol, auth and quirks, but always through the URL guard, like a custom endpoint. The connection always carries the URL, so the user's other devices, which don't have the manifest, use it as an OpenAI-compatible endpoint. The settings format doesn't change.
- **Tools:** `codefree setup <id>` and `launch <id>` take a local tool after this device approves it: the CLI shows the config file `setup` writes and the command `launch` runs, and asks (`--yes` approves without asking). The approval (`local_tool_approval`) is a SHA-256 fingerprint of the manifest's `config` and `launch`; a changed manifest asks again. Registry tools need no approval.
- **MCP servers:** `codefree mcp add <name> --from <id>` takes a local MCP server manifest like a registry one; the server is then approved per device as any MCP config is (MCP, above).
- **A running gateway** reloads after `registry add` and `remove`.

## Tool-calling quality

- **The weekly probe** (ADR-028; `probeToolCalling` in `packages/catalog`, run by tool-probe.yml):
  - It sends one request per model, with one declared tool (`get_weather`), using the maintainer's free-tier keys (`PROBE_KEY_<PROVIDER>` secrets). It checks up to 5 models per provider each week, the ones checked longest ago first.
  - `verified`: a structured call with JSON arguments that name Paris. `recovered`: the call was written as text and `recoverToolCalls` turns it back. `broken`: anything else.
  - A request the provider refuses or can't serve (rate limit, auth, network, server error) records nothing, so the last result stands.
  - The nightly build writes each model's `tool_calling: {status, checked}` into the catalog and keeps it until the next probe replaces it.
- **Routing:** the gateway reads `tool_calling` from the catalog cached on the machine, not from the settings, so it's never stale.
  - A request with tools skips a model whose tool calling is `broken`, and the error names it ("lacks tool calling").
  - For the router's quality score, `verified` counts as 1 and `recovered` as 0.6, so coding profiles in auto mode prefer verified models.
- Use pinned profiles for agents.
- Recover tool calls that a model wrote as text (`recoverToolCalls`), only for declared tools.
- If output can't be repaired, return an error.
