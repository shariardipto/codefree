// SPDX-License-Identifier: Apache-2.0
// Gate D (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check. Run it with
// `pnpm gate:d`. Like the other gates, it never needs live keys: probes and providers are fixtures, and the checks
// that need a person (ACP in real editors) say so.
import { describe, expect, it } from 'vitest';
import { runCheck } from '../lib/run.js';

const MINUTES = 60_000;
const vitest = (pkg: string, args: string[]) =>
  runCheck('pnpm', ['--filter', pkg, 'exec', 'vitest', 'run', ...args]);

describe('Gate D', () => {
  it.todo('D1.1 200 cloud providers pass the nightly probe (P3-02, P3-04a, P3-04b)');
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
  it.todo(
    'D2 ACP works in Zed and in one JetBrains IDE: the ACP fixture passes here, the maintainer checks the editors (P3-07)',
  );
  it.todo('D3 the desktop app runs on Windows, macOS and Linux (P3-11, P3-12, P3-13)');
  it.todo('D4 at least 30% headroom remains on every free limit (P3-15)');
});
