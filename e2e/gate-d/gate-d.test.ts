// SPDX-License-Identifier: Apache-2.0
// Gate D (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check. Run it with
// `pnpm gate:d`. Like the other gates, it never needs live keys: probes and providers are fixtures, and the checks
// that need a person say so (ACP in real editors is deferred: ADR-037). D1.1 reads what the nightly probe found, from the catalog the
// catalog job publishes (signed), so it never calls a provider itself.
import { readFileSync } from 'node:fs';
import { parseCatalog, verifyCatalog } from '@codefree/catalog';
import { DEFAULT_ENDPOINTS } from '@codefree/shared';
import { describe, expect, it } from 'vitest';
import { runCheck } from '../lib/run.js';

const MINUTES = 60_000;
const vitest = (pkg: string, args: string[]) =>
  runCheck('pnpm', ['--filter', pkg, 'exec', 'vitest', 'run', ...args]);

describe('Gate D', () => {
  it('D1.1 at least 120 cloud providers pass the nightly probe, and every other one is disabled (P3-02, P3-04a, P3-04b; ADR-031)', async () => {
    const url = DEFAULT_ENDPOINTS.catalog_mirror;
    const [body, sig] = await Promise.all([fetch(url), fetch(`${url}.sig`)]);
    expect(
      body.ok && sig.ok,
      `No published catalog at ${url}: run catalog.yml (it needs CATALOG_SIGNING_KEY).`,
    ).toBe(true);
    const text = await body.text();
    expect(
      await verifyCatalog(text, (await sig.text()).trim()),
      'The published catalog failed its signature check.',
    ).toBe(true);
    const catalog = parseCatalog(text);
    const cloud = (catalog?.providers ?? []).filter((p) => !p.local && !p.base_url.includes('{'));
    const unprobed = cloud.filter((p) => !p.probe).map((p) => p.id);
    expect(
      unprobed,
      'Providers the published catalog has no probe result for: run catalog.yml with --probe.',
    ).toEqual([]);
    const passing = cloud.filter((p) => p.probe?.ok).length;
    expect(
      passing,
      `${passing} cloud providers pass the nightly probe; Gate D1.1 needs 120.`,
    ).toBeGreaterThanOrEqual(120);
  });
  it(
    'D1.2 a provider that fails the probe is disabled within 24 h, and clients skip it (P3-02, P3-03)',
    () => {
      // The nightly build disables a failing provider the same night, and enables it the night it passes.
      const catalog = vitest('@codefree/catalog', ['test/liveness.test.ts']);
      expect(catalog.code, catalog.tail).toBe(0);
      // The router skips it and names the gap; the CLI and the web app say it's disabled.
      const router = vitest('@codefree/gateway-core', ['test/router.test.ts', '-t', 'disabled']);
      expect(router.code, router.tail).toBe(0);
      const cli = vitest('@codefree/cli', ['test/catalog.test.ts', '-t', 'disabled']);
      expect(cli.code, cli.tail).toBe(0);
      const web = vitest('@codefree/web', ['test/catalog.test.ts']);
      expect(web.code, web.tail).toBe(0);
    },
    10 * MINUTES,
  );
  it(
    'D2 ACP works in Zed and in one JetBrains IDE: the ACP editor fixture passes (P3-07; the editors by hand are deferred, ADR-037)',
    () => {
      // The bridge against an editor fixture: modes, updates, permissions, cancel, secret files.
      const bridge = vitest('@codefree/agent', ['test/acp.test.ts']);
      expect(bridge.code, bridge.tail).toBe(0);
      // `codefree acp` itself fixes the sample repo as an editor drives it.
      const cli = vitest('@codefree/cli', ['test/agent-commands.test.ts', '-t', 'acp']);
      expect(cli.code, cli.tail).toBe(0);
      // Trying it in the editors by hand is deferred until someone who uses them does (ADR-037).
    },
    10 * MINUTES,
  );
  // The packaged app starts and answers on each system in release.yml's desktop job (a dry run is enough):
  // apps/desktop/scripts/smoke.mjs checks the UI, the bundled CLI and the Electron fuses.
  it('D3 the desktop app is packaged and smoke-tested on Windows, macOS and Linux (release.yml)', () => {
    const release = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');
    const desktop = release.slice(release.indexOf('\n  desktop:\n'), release.indexOf('\n  publish:\n'));
    for (const os of ['windows-latest', 'macos-latest', 'ubuntu-latest'])
      expect(desktop).toContain(`os: ${os}`);
    expect(desktop).toContain('apps/desktop/scripts/package.mjs');
    expect(desktop).toContain('apps/desktop/scripts/smoke.mjs');
    expect(desktop).toMatch(/xvfb-run -a node apps\/desktop\/scripts\/smoke\.mjs/);
  });
  it(
    'D4 at least 30% headroom remains on every free limit at about 10,000 daily users (P3-15, P5-13; ADR-044 raised it from the 4,600 of ADR-036)',
    () => {
      // The plan: every daily free limit at or under 70%, the line quota-watch alerts at.
      const plan = vitest('@codefree/ops', ['test/headroom.test.ts']);
      expect(plan.code, plan.tail).toBe(0);
      // The simulated days average within the per-user budget the plan uses, and no day passes the busy-day ceilings.
      const budget = vitest('@codefree/api', ['test/budget.workerd.test.ts']);
      expect(budget.code, budget.tail).toBe(0);
      // ACP adds nothing: it makes no call to the API. (Pairing, which also made none, was removed: ADR-040.)
      const local = vitest('@codefree/cli', ['test/agent-commands.test.ts', '-t', 'no call to the API']);
      expect(local.code, local.tail).toBe(0);
    },
    10 * MINUTES,
  );
});
