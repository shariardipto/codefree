// SPDX-License-Identifier: Apache-2.0
// Gate F (doc/11-roadmap.md; ADR-040 to ADR-044). A check stays `it.todo` until its task lands; never delete a check.
// Run it with `pnpm gate:f`. Like the other gates, it never needs live keys or a live provider: providers are
// fixtures on this computer. The browser checks need Playwright's Chromium, or CODEFREE_BROWSER_CHANNEL=msedge.
import { describe, expect, it } from 'vitest';
import { runCheck } from '../lib/run.js';

const MINUTES = 60_000;
const vitest = (pkg: string, args: string[]) =>
  runCheck('pnpm', ['--filter', pkg, 'exec', 'vitest', 'run', ...args]);
const expectPass = (r: { code: number; tail: string }) => expect(r.code, r.tail).toBe(0);

describe('Gate F', () => {
  it(
    'F1 in the CLI, the desktop app and VS Code: sign in, pick a provider, connect a key, pick a model and use it, with no passphrase or other step (P5-06, P5-10, P5-11)',
    () => {
      // The CLI: two machines sign in, add a key, pick a model and chat; there is no unlock step.
      expectPass(vitest('@codefree/cli', ['test/cli.test.ts', '-t', 'two machines|no unlock step']));
      // The desktop app: signs in through its CLI, connects a provider, picks a model and chats through the gateway.
      expectPass(vitest('@codefree/desktop', ['test/sign-in.test.ts']));
      // VS Code: signs in, then connects a provider, picks its model and shows usage through the CLI.
      expectPass(vitest('@codefree/vscode', ['test/connect.test.ts', 'test/settings.test.ts']));
    },
    15 * MINUTES,
  );
  it(
    'F2 a change in one client shows in another on its next start or focus, and a running gateway uses a newly added key or model on its first request, with no live server (P5-02, P5-04, P5-06)',
    () => {
      // A key added on one machine works on another on its first request; the gateway reads on demand.
      expectPass(vitest('@codefree/cli', ['test/gate-b.test.ts', '-t', 'B1\\.2|B2']));
      // A change through the desktop app's bridge reaches the running gateway; a change here reloads it.
      expectPass(vitest('@codefree/cli', ['test/gateway-reload.test.ts']));
      // The settings API: versions, 304 when nothing changed, 412 on a stale write.
      expectPass(
        vitest('@codefree/api', ['--project', 'workerd', 'test/api.workerd.test.ts', '-t', 'settings API']),
      );
    },
    10 * MINUTES,
  );
  it(
    'F3 the website runs no AI: no Playground, no provider origins in its CSP, and its landing, download and setup pages are static files (P5-08, P5-09)',
    () => {
      expectPass(vitest('@codefree/web', ['test/site.test.ts']));
      expectPass(vitest('@codefree/shared', ['test/csp.test.ts']));
    },
    10 * MINUTES,
  );
  it(
    'F4 the dashboard shows connected providers, models and daily usage totals, with remaining tokens where the provider reports them (P5-05, P5-07, P5-09)',
    () => {
      // The dashboard's steps run in order in one signed-in browser, so the file runs whole.
      expectPass(vitest('@codefree/web', ['test/pages.test.ts']));
      // Devices upload daily totals and what providers say is left; the API adds them up.
      expectPass(vitest('@codefree/cli', ['test/usage-upload.test.ts']));
      expectPass(
        vitest('@codefree/api', ['--project', 'workerd', 'test/api.workerd.test.ts', '-t', 'usage API']),
      );
    },
    10 * MINUTES,
  );
  it(
    'F5 keys in D1 and backups are ciphertext, the website never receives a plaintext key, and no log holds one (P5-03, P5-04, P5-09)',
    () => {
      // D1 holds ciphertext, the website gets hints only, and no log line holds a key, on workerd and Node.
      expectPass(vitest('@codefree/api', ['-t', 'seals keys|never logs a key']));
      // A backup export holds the keys only sealed, and opens only with the Worker's key.
      expectPass(vitest('@codefree/ops', ['test/restore.test.ts']));
      // The dashboard never gets a key back (its pages.test.ts runs in F4); the CLI keeps keys sealed on the machine.
      expectPass(vitest('@codefree/cli', ['test/cli.test.ts', '-t', 'two machines']));
    },
    10 * MINUTES,
  );
  it(
    'F6 at least 30% headroom on every free limit at about 10,000 daily users (P5-13)',
    () => {
      expectPass(vitest('@codefree/ops', ['test/headroom.test.ts']));
      // The simulated days average within ADR-044's budget, and no day passes the busy-day ceilings.
      expectPass(vitest('@codefree/api', ['--project', 'workerd', 'test/budget.workerd.test.ts']));
    },
    10 * MINUTES,
  );
});
