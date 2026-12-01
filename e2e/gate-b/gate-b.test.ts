// SPDX-License-Identifier: Apache-2.0
// Gate B (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check.
// Provider calls replay recorded fixtures (AGENTS.md): Gate B never needs live keys. Run it with `pnpm gate:b`
// (the browser checks need Playwright's Chromium, or CODEFREE_BROWSER_CHANNEL=msedge).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runCheck } from '../lib/run.js';

const MINUTES = 60_000;
const vitest = (pkg: string, args: string[]) =>
  runCheck('pnpm', ['--filter', pkg, 'exec', 'vitest', 'run', ...args]);
/** The CLI's end-to-end Gate B file, limited to some of its checks (they run in order, sharing machines). */
const cliGate = (pattern: string) => vitest('@codefree/cli', ['test/gate-b.test.ts', '-t', pattern]);

describe('Gate B', () => {
  it(
    'B1.1 web: sign in, add Groq and Gemini keys (P1-12, P1-13; ADR-041 removed the passphrase: sign-in is the only step)',
    () => {
      const r = vitest('@codefree/web', ['test/pages.test.ts']);
      expect(r.code, r.tail).toBe(0);
    },
    10 * MINUTES,
  );
  it(
    'B1.2 two CI machines: `login`, `setup claude-code`, `setup codex` (P1-08, P1-09; ADR-041 removed `unlock`)',
    () => {
      const r = cliGate('B1\\.2');
      expect(r.code, r.tail).toBe(0);
    },
    5 * MINUTES,
  );
  it(
    'B1.3 both tools complete a request through the local gateway with no key re-entry (P1-06, P1-09)',
    () => {
      const r = cliGate('B1\\.[23]');
      expect(r.code, r.tail).toBe(0);
    },
    5 * MINUTES,
  );
  it(
    'B2 sync: a key added on machine A works on machine B on its first request (P1-03, P1-04, P1-10; ADR-042 and ADR-044 replaced the live server and the 10 s with a read on demand)',
    () => {
      const r = cliGate('B2');
      expect(r.code, r.tail).toBe(0);
    },
    5 * MINUTES,
  );
  it(
    'B3 Playground: streams answers from 3 browser-enabled providers (P1-14; superseded by ADR-040: the website runs no AI, so the check is that it has none)',
    () => {
      const r = vitest('@codefree/web', ['test/site.test.ts', '-t', 'no AI']);
      expect(r.code, r.tail).toBe(0);
    },
    10 * MINUTES,
  );
  it(
    'B4 offline: with the API stopped both machines keep serving, and changes sync after it restarts (P1-10)',
    () => {
      const r = cliGate('B1\\.2|B4');
      expect(r.code, r.tail).toBe(0);
    },
    5 * MINUTES,
  );
  it(
    "B5 budget: apps/api/test/budget.workerd.test.ts passes with no todos left (P1-04, P1-08, P1-12; the budget is ADR-044's)",
    () => {
      const file = new URL('../../apps/api/test/budget.workerd.test.ts', import.meta.url);
      expect(readFileSync(file, 'utf8')).not.toMatch(/\bit\.todo\(/);
      const r = vitest('@codefree/api', ['--project', 'workerd', 'test/budget.workerd.test.ts']);
      expect(r.code, r.tail).toBe(0);
    },
    5 * MINUTES,
  );
  it.todo(
    'B6 review: the maintainer signs off crypto, auth, the sync handlers, the gateway auth and the CSP',
  );

  it('harness can run a workspace command', () => {
    const r = runCheck('pnpm', ['--filter', '@codefree/shared', 'typecheck']);
    expect(r.code, r.tail).toBe(0);
  });
});
