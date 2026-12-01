// SPDX-License-Identifier: Apache-2.0
// Gate E (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check. Run it with
// `pnpm gate:e`. Like the other gates, it never needs live keys or a live provider: manifests, catalogs and models
// are fixtures. E1's browser part needs Playwright's Chromium, or CODEFREE_BROWSER_CHANNEL=msedge.
import { describe, expect, it } from 'vitest';
import { runCheck } from '../lib/run.js';

const MINUTES = 60_000;
const vitest = (pkg: string, args: string[]) =>
  runCheck('pnpm', ['--filter', pkg, 'exec', 'vitest', 'run', ...args]);

describe('Gate E', () => {
  it(
    'E1 the registry site lists every provider, tool and MCP server, with probe results, as static files, and passes the accessibility checks (P4-02, P4-04, P4-05)',
    () => {
      // Every manifest, MCP servers included, passes its schema; the guide's example and the issue forms too.
      const registry = vitest('@codefree/registry', ['test/manifests.test.ts', 'test/contributing.test.ts']);
      expect(registry.code, registry.tail).toBe(0);
      // A page per entry with the probe's result, links that lead somewhere, the Worker never running for it,
      // and axe and the filter in a browser with the web CSP.
      const site = vitest('@codefree/web', ['test/registry-site.test.ts']);
      expect(site.code, site.tail).toBe(0);
    },
    10 * MINUTES,
  );
  it(
    'E2 a manifest added with codefree registry add works, after approval on the device, and a bad one is refused with the reason (P4-02, P4-03)',
    () => {
      // Each kind where it belongs, the refusals, and a local tool's approval (asked again after a change).
      const plugins = vitest('@codefree/cli', ['test/registry.test.ts']);
      expect(plugins.code, plugins.tail).toBe(0);
      // An MCP server from a manifest runs only once each machine approves it.
      const mcp = vitest('@codefree/cli', ['test/mcp.test.ts']);
      expect(mcp.code, mcp.tail).toBe(0);
    },
    10 * MINUTES,
  );
  // ADR-040 superseded ADR-039: there is no Playground and no chat export. The check is that the website has no chat,
  // and that the desktop app's chat stays on the device, reaching the gateway only through the app.
  it(
    'E3 a Playground chat exported on one device imports on another with its passphrase, and a wrong passphrase or changed file imports nothing (P4-06, P4-07; superseded by ADR-040: no Playground, no export)',
    () => {
      const site = vitest('@codefree/web', ['test/site.test.ts', '-t', 'no AI']);
      expect(site.code, site.tail).toBe(0);
      const desktop = vitest('@codefree/desktop', [
        'test/app.test.ts',
        '-t',
        'the chat reaches it only through the app',
      ]);
      expect(desktop.code, desktop.tail).toBe(0);
    },
    10 * MINUTES,
  );
  it(
    'E4 Phase 4 adds no hosted requests: Gate D4 headroom checks still pass (P4-04)',
    () => {
      // The headroom plan and the per-user budget, as Gate D4 runs them.
      const plan = vitest('@codefree/ops', ['test/headroom.test.ts']);
      expect(plan.code, plan.tail).toBe(0);
      const budget = vitest('@codefree/api', ['test/budget.workerd.test.ts']);
      expect(budget.code, budget.tail).toBe(0);
      // The registry site is static files (no Worker request), and manifests stay on the device (no API call).
      const site = vitest('@codefree/web', ['test/registry-site.test.ts', '-t', 'static files']);
      expect(site.code, site.tail).toBe(0);
      const local = vitest('@codefree/cli', ['test/registry.test.ts', '-t', 'no call to the API']);
      expect(local.code, local.tail).toBe(0);
    },
    10 * MINUTES,
  );
});
