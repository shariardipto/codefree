// SPDX-License-Identifier: Apache-2.0
// Gate B (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check.
// Provider calls replay recorded fixtures (AGENTS.md): Gate B never needs live keys.
import { describe, it } from 'vitest';

describe('Gate B', () => {
  it.todo('B1.1 web: sign in, set a passphrase, add Groq and Gemini keys (P1-12, P1-13)');
  it.todo('B1.2 two CI machines: `login`, `unlock`, `setup claude-code`, `setup codex` (P1-08, P1-09)');
  it.todo('B1.3 both tools complete a request through the local gateway with no key re-entry (P1-06, P1-09)');
  it.todo('B2 sync: a key added on machine A works on machine B within 10 s (P1-03, P1-04, P1-10)');
  it.todo('B3 Playground: streams answers from 3 browser-enabled providers (P1-14)');
  it.todo(
    'B4 offline: with the API stopped both machines keep serving, and changes sync after it restarts (P1-10)',
  );
  it.todo('B5 budget: apps/api/test/budget.workerd.test.ts passes with no todos left (P1-04, P1-08, P1-12)');
  it.todo(
    'B6 review: the maintainer signs off crypto, auth, the sync handlers, the gateway auth and the CSP',
  );
});
