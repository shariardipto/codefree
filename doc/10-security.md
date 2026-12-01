# 10 Security

The server knows nothing, the gateway is local, and the web app is locked down. A full breach of the hosted side exposes only emails and ciphertext.

## Threats and controls

| Threat | Control |
| --- | --- |
| Server or DB breach | End-to-end encryption (06-crypto.md). Nothing on the server can be decrypted |
| Offline passphrase guessing | Argon2id (64 MiB, t=3), at least 12 characters with zxcvbn ≥ 3. A 256-bit recovery key |
| XSS in the web app | The CSP below, Trusted Types, no third-party code, sanitized Markdown, a non-extractable vault key |
| Stolen session | Opaque token with instant revoke. Stored in the keychain, SecretStorage or an HttpOnly cookie. New-device banner. CLI and IDE sessions can't approve devices or delete the account |
| Stolen unlocked device | Revoke it, rotate the vault key, rotate the provider keys |
| Google or GitHub account takeover | Link only on verified email, `trustedProviders` empty, audit_log |
| Leaked `cfk_` token | Limited to one tool and profile, localhost only, stored hashed, revocable. The prefix lets secret scanners find it |
| A web page attacking the local gateway | Bind to 127.0.0.1. Always require a token. Host allowlist against DNS rebinding. No wildcard CORS. The web origin is allowed only after pairing: the user types the code the page shows into `codefree gateway pair`, and the token works only from that origin (04-gateway, Pairing) |
| SSRF | Only the gateway fetches custom URLs, through url-guard (04-gateway.md). The Worker never fetches user-supplied URLs |
| Code or secrets sent to providers | Data-policy filters, a Private profile, prompt logging off, isSecretFile, optional secret masking |
| A command pushed to every machine through a synced MCP config (stolen session, compromised device) | Nothing runs until each device approves the exact command, arguments and env (a fingerprint); any change needs approving again. Servers get no `CODEFREE_*` variables. `/mcp` needs a token with the `mcp` scope (`apps/cli/src/mcp`, `packages/gateway-core/src/mcp.ts`) |
| A manifest added as a plugin that redirects a key, writes outside its tool's config, or runs a command (ADR-038) | Checked against the registry's schemas; kept on the device, never synced or fetched; can't take a known id; local providers always go through url-guard; a local tool writes only inside the home folder and runs only a command on PATH, after the device approves both (a fingerprint; a change asks again) (`apps/cli/src/manifests.ts`) |
| A leaked database or backup holding provider keys (Phase 5) | Keys are AES-256-GCM ciphertext under `KEY_ENCRYPTION_KEY`, a Worker secret kept apart from backups, bound to the user and connection; plaintext goes only to the user's signed-in devices and is never logged (`packages/crypto/src/keyring.ts`; ADR-041). A compromised Worker could still decrypt them: the trade-off ADR-041 accepts |
| Agent damage | Agent permission rules, commandRisk (the same in the terminal, VS Code and ACP editors, where a risky command can't be allowed for a whole session), paths confined to the workspace, ask before edit, Undo all (`packages/agent/src/safety.ts` and `tools.ts`). On disk, every path is checked against the real path of the root, so a symlink or junction can't lead outside; commands run in the root with a timeout and cancel that stop the whole process tree, and without `CODEFREE_*` variables (`apps/cli/src/agent/workspace.ts`) |
| Quota abuse | Per-user and per-IP limits, quotas (05-accounts-sync.md), `blocked_at`, quota alerts. The client IP comes from exactly one trusted header: `cf-connecting-ip` on Workers, or on Node the internal `x-codefree-client-ip`, which the entry sets from the socket or from `CODEFREE_PROXY_IP_HEADER` |
| Supply chain | Sigstore, SBOM, npm provenance, pinned dependencies with a minimum release age, Dependabot, dependency review |
| Backup leak | `age` encryption on top of item encryption, private repo, key kept offline |
| Misuse of the catalog key | Key lives only in an Actions secret. Clients reject bad signatures. Rotation follows R6 in 16-operations.md |
| Provider terms | Users bring their own keys only, terms are linked on connect, and a warning shows for many free accounts |

## Web app CSP (sent with every HTML response)

`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:* <browser-enabled provider origins, from the catalog at build>; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; require-trusted-types-for 'script'; trusted-types`

- **Source:** `webCsp` in `packages/shared/src/csp.ts`, with `x-content-type-options: nosniff`, `referrer-policy: no-referrer`, `cross-origin-opener-policy: same-origin` and a `permissions-policy` that turns off the camera, microphone, location, payment and USB.
- **`'wasm-unsafe-eval'`:** lets Argon2id (hash-wasm) compile its WebAssembly. It allows no JS eval (ADR-025).
- **`trusted-types` with no names:** no Trusted Types policy can be made, so every HTML or script sink is blocked. zod's eval probe is turned off (`apps/web/src/no-eval.ts`), because the probe alone is a violation.
- **connect-src:** https origins only, from providers with `browser.cors: true` in the catalog the deploy ships (`CODEFREE_CATALOG` at build). Anything else is dropped. Plus the local gateway, `http://127.0.0.1:*` (ADR-032): by address, never a name like `localhost`, on any port, since the user picks the gateway's port. The gateway answers only pages it paired with.
- **Delivery:** the web build writes `dist/_headers`. Cloudflare's static assets send it on the Worker. The Docker server reads the same file (`mountWeb` in `apps/api/src/web.ts`). The browser tests fail on any CSP violation.

- **Banned:** inline scripts, eval, and third-party scripts, fonts, analytics or CDNs.

## Desktop app (Electron; `apps/desktop/src/security.ts`, `main.ts`; ADR-033)

- **Renderer:** context isolation, the OS sandbox (`app.enableSandbox()`), no Node in pages, workers or frames, web security on, no insecure content, no `<webview>`.
- **Content:** only the app's own pages, from `app://codefree` (a standard, secure scheme). Every response carries the web CSP from the build's `_headers`, so no remote script or connection is allowed beyond the web's.
- **Navigation:** pages can't navigate or redirect away from `app://codefree`. `window.open` never opens a window: https links (without credentials) open in the user's browser, anything else is dropped.
- **Permissions:** only `clipboard-sanitized-write` (since Phase 5: the chat reaches the gateway through the main process, so the page needs no `local-network-access`). Earlier: `local-network-access` too (the local gateway; the CSP still allows only `http://127.0.0.1:*`), and only for the app's pages. Everything else is denied.
- **Chat proxy** (Phase 5): `/gateway/models` (GET) and `/gateway/chat/completions` (POST) only, forwarded by the main process with a CLI-minted `desktop` tool token the page never sees (`apps/desktop/src/main.ts`).
- **Preload:** two functions since Phase 5, `status()` and `signIn()` (`approvePairing(code)` went with pairing), over IPC channels, which answer only the app's own frames. `approvePairing` takes only a pairing code and approves only a request from `app://codefree`.
- **Session:** the app never holds one. Its account calls go through `codefree bridge --stdio`, which adds the CLI's session, reaches only `/api/v1/*` on the CLI's server, and sends nothing while signed out. The approval page opens in the user's browser (https only).
- **Fuses** (`apps/desktop/electron-builder.yml`): the packaged binary can't run as Node (`RunAsNode` off), ignores `NODE_OPTIONS` and `--inspect` flags, loads the app only from its asar archive and checks the archive's integrity, encrypts cookies, and gives `file:` no extra privileges. The release's smoke test reads them from each binary.
- **Development settings:** an installed app ignores `CODEFREE_DESKTOP_CLI` and `CODEFREE_DESKTOP_USER_DATA` (`appSettings`), so nothing in its environment can swap the CLI it runs, which holds the user's keys and session, or move its profile. The smoke test sets both and checks that the packaged app ignores them.
- **Tests:** `apps/desktop/test/app.test.ts` starts the app and checks each of these on the live window.

## VS Code webview CSP

`default-src 'none'; script-src 'nonce-<new each render>'; style-src <webview>; img-src <webview>; font-src <webview>; connect-src 'none'; form-action 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types 'none'`

- **Source:** `panelCsp` in `apps/vscode/src/panel.ts`. `<webview>` is the webview's `cspSource`. Local resources are limited to the extension's `media/` folder.
- **The page:** one script, the extension's own, loaded by nonce. There's no inline code, no inline styles or handlers, no forms and no network. With no Trusted Types policies, the script builds the DOM with `createElement` and `textContent` only (`test/panel.test.ts`).
- **Messages:** the page talks to the extension only through `postMessage`. The extension acts only on the message types it knows.
- **Playground images:** attachments the user picked show as `data:` URLs, which `img-src 'self' data:` already allows, so the CSP is unchanged. They never come from the network, and model answers still draw no images.
- **Markdown:** sanitized, with raw HTML off. `apps/web/src/lib/markdown.tsx` builds React elements and never an HTML string: raw HTML shows as text, only http(s) links become links, and images aren't rendered (`test/markdown.test.tsx`).
- **Logging:** never log headers or keys, not even to the console.

## Code rules

1. Never log secrets, tokens, keys, passphrases, prompts or replies.
2. Every hosted route checks the session and its scope, and filters by the session's `user_id`.
3. Validate all input with Zod, in both the API and the gateway.
4. Compare tokens in constant time, and store only hashes.
5. No eval, no `new Function`, no dynamic import of user-supplied paths.
6. For crypto, use only WebCrypto and hash-wasm, with random nonces.
7. Hosted errors never include stack traces or internal details.

The paths that need maintainer review are listed in AGENTS.md.
