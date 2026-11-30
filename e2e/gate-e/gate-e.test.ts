// SPDX-License-Identifier: Apache-2.0
// Gate E (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check. Run it with
// `pnpm gate:e`. Like the other gates, it never needs live keys or a live provider: manifests, catalogs and models
// are fixtures.
import { describe, it } from 'vitest';

describe('Gate E', () => {
  it.todo(
    'E1 the registry site lists every provider, tool and MCP server, with probe results, as static files, and passes the accessibility checks (P4-02, P4-04, P4-05)',
  );
  it.todo(
    'E2 a manifest added with codefree registry add works, after approval on the device, and a bad one is refused with the reason (P4-02, P4-03)',
  );
  it.todo(
    'E3 a Playground chat exported on one device imports on another with its passphrase, and a wrong passphrase or changed file imports nothing (P4-06, P4-07)',
  );
  it.todo('E4 Phase 4 adds no hosted requests: Gate D4 headroom checks still pass (P4-04, P4-07)');
});
