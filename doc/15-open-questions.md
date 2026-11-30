# 15 Open questions and risks

Resolve each question in the phase listed. Move the answer into the doc it belongs in, then delete the row.

| # | Question | How to resolve | Phase |
| --- | --- | --- | --- |
| Q1 | Google sign-in works on workers.dev while the app is in Testing (checked 2026-11-29). Can it be published for everyone? Brand verification may need the domain verified in Search Console | Try before Gate B (Audience → Publish app). If refused, Google stays test-users-only until there's a domain | 1 |
| Q5 | Are static assets still served after the daily Worker limit is hit? | Test on a spare free account | 1 |
| Q6 | Which providers allow CORS, and which headers do they need? | The probe is built (04-gateway.md, the browser field) and records answers in the manifests nightly. Closes after the first runs, once the Playground's provider list has been reviewed | 1 |
| Q9 | Will SignPath approve us? | Apply after the first release | 2 |
| Q10 | Does Chrome's Local Network Access block the Playground from reaching 127.0.0.1? | Build a prototype | 3 |
| Q11 | Do any provider terms forbid third-party or browser clients? | Check `terms_url` in each manifest | 1 |

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Cloudflare shrinks the Free plan | The Docker build and discovery (16-operations.md). quota-watch |
| Gate D1 needs 200 cloud providers that pass the probe; 114 pass today (150 manifests, with local servers and URLs with placeholders) | P3-04a/b add manifests from regional clouds and gateways too. If 200 reachable OpenAI-compatible providers don't exist, ask the maintainer to change the gate rather than count dead ones |
| The daily limit is reached | Budget rules plus the CI test, alerts at 70%, local-first clients |
| Quota abuse | Rate limits, quotas, `blocked_at` |
| A user loses both the passphrase and the recovery key | Warnings at setup, recovery-key confirmation, passphrase change from an unlocked device |
| XSS in the web app | CSP, Trusted Types, no third-party code, review |
| Free models make bad tool calls | Probes, pinned profiles, tool-call recovery, explicit errors |
| Free tiers change | `verified` dates, nightly probes, auto-disable |
| Translation loses information | Pass-through, golden tests |
| D1 hits 500 MB | Quotas, sharding to 10 databases |
| Agent-written security code is unsafe | Maintainer review, test vectors, no custom crypto |
| Windows differences | Windows CI, native keychain, winget and Scoop |
| Scope creep | Gates and non-goals |
