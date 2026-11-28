// SPDX-License-Identifier: Apache-2.0
// Gate A (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check.
import { describe, expect, it } from 'vitest';
import { runCheck } from '../lib/run.js';

const pnpmFilter = (pkg: string, script = 'test') => runCheck('pnpm', ['--filter', pkg, script]);

describe('Gate A', () => {
  it('A1 router: gateway-core routing, health and tool-call recovery tests pass (P0-08)', () => {
    const r = pnpmFilter('@codefree/gateway-core');
    expect(r.code, r.tail).toBe(0);
  });
  it('A2 translators: golden tests pass for every Chat/Responses/Messages pair (P0-05)', () => {
    const r = pnpmFilter('@codefree/canonical');
    expect(r.code, r.tail).toBe(0);
  });
  it('A3 crypto: vectors identical in Node, workerd, Chromium and Bun (P0-09)', () => {
    const vitest = pnpmFilter('@codefree/crypto');
    expect(vitest.code, vitest.tail).toBe(0);
    const bun = pnpmFilter('@codefree/crypto', 'test:bun');
    expect(bun.code, bun.tail).toBe(0);
  });
  it('A4 api: one API suite passes on workerd and Node (P0-11)', () => {
    const r = pnpmFilter('@codefree/api');
    expect(r.code, r.tail).toBe(0);
  });
  // Google passed live on 2026-11-29. Tick this when the maintainer's GitHub retest passes.
  it.todo('A5 demo: Google and GitHub sign-in on workers.dev (maintainer, manual)');

  it('harness can run a workspace command', () => {
    const r = pnpmFilter('@codefree/shared', 'typecheck');
    expect(r.code, r.tail).toBe(0);
  });
});
