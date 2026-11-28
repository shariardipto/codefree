# @codefree/auth

Sign-in and device sessions for the hosted API (REVIEW REQUIRED). Spec: `doc/05-accounts-sync.md`.

| Module | Does |
| --- | --- |
| `config.ts` | `createAuth`: Better Auth with Google and GitHub, bearer sessions, the CLI device grant, encrypted provider tokens, device rows from session hooks |
| `permissions.ts` | Device kind → permissions. `authRouteRule`: the Better Auth routes that are exposed (deny by default) |
| `devices.ts` | `describeDevice`, the device cap, last-seen (hourly), list, rename and revoke |
| `connect.ts` | IDE connect: single-use 8-character codes bound to state and PKCE S256 |
| `context.ts` | `authenticate`: the caller, their device and their permissions |
| `client-ip.ts` | The one trusted client-IP header, and how the Node entry sets it |

Exported from `src/index.ts` only.
