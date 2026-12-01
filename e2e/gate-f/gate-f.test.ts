// SPDX-License-Identifier: Apache-2.0
// Gate F (doc/11-roadmap.md; ADR-040 to ADR-044). A check stays `it.todo` until its task lands; never delete a check.
// Run it with `pnpm gate:f`. Like the other gates, it never needs live keys or a live provider.
import { describe, it } from 'vitest';

describe('Gate F', () => {
  it.todo(
    'F1 in the CLI, the desktop app and VS Code: sign in, pick a provider, connect a key, pick a model and use it, with no passphrase or other step (P5-06, P5-10, P5-11)',
  );
  it.todo(
    'F2 a change in one client shows in another on its next start or focus, and a running gateway uses a newly added key or model on its first request, with no live server (P5-02, P5-04, P5-06)',
  );
  it.todo(
    'F3 the website runs no AI: no Playground, no provider origins in its CSP, and its landing, download and setup pages are static files (P5-08, P5-09)',
  );
  it.todo(
    'F4 the dashboard shows connected providers, models and daily usage totals, with remaining tokens where the provider reports them (P5-05, P5-07, P5-09)',
  );
  it.todo(
    'F5 keys in D1 and backups are ciphertext, the website never receives a plaintext key, and no log holds one (P5-03, P5-04, P5-09)',
  );
  it.todo('F6 at least 30% headroom on every free limit at about 10,000 daily users (P5-13)');
});
