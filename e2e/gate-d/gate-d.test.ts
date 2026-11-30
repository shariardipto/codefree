// SPDX-License-Identifier: Apache-2.0
// Gate D (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check. Run it with
// `pnpm gate:d`. Like the other gates, it never needs live keys: probes and providers are fixtures, and the checks
// that need a person (ACP in real editors) say so.
import { describe, it } from 'vitest';

describe('Gate D', () => {
  it.todo('D1.1 200 cloud providers pass the nightly probe (P3-02, P3-04a, P3-04b)');
  it.todo('D1.2 a provider that fails the probe is disabled within 24 h, and clients skip it (P3-02, P3-03)');
  it.todo(
    'D2 ACP works in Zed and in one JetBrains IDE: the ACP fixture passes here, the maintainer checks the editors (P3-07)',
  );
  it.todo('D3 the desktop app runs on Windows, macOS and Linux (P3-11, P3-12, P3-13)');
  it.todo('D4 at least 30% headroom remains on every free limit (P3-15)');
});
