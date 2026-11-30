// SPDX-License-Identifier: Apache-2.0
// Disabled providers on the web (doc/04-gateway.md, catalog): the nightly probe's failures are hidden from the
// catalog list, and a connection to one says why its requests are skipped.
import type { CatalogProvider } from '@codefree/catalog';
import { describe, expect, it } from 'vitest';
import { disabledNotice, isDisabled, visibleProviders } from '../src/lib/catalog.js';

const provider = (id: string, extra: Partial<CatalogProvider> = {}): CatalogProvider => ({
  id,
  name: id.toUpperCase(),
  protocol: 'openai-chat',
  base_url: `https://api.${id}.test/v1`,
  auth: { type: 'bearer' },
  discovery: { type: 'openai-models' },
  quirks: [],
  status: 'unverified',
  models: [],
  ...extra,
});
const filters = { query: '', onlyBrowser: false, onlyLocal: false, onlyFree: false, protocol: '' };

describe('disabled providers', () => {
  const down = provider('down', {
    probe: { ok: false, checked: '2026-12-02', since: '2026-12-01', detail: 'HTTP 404' },
  });
  const up = provider('up', { probe: { ok: true, checked: '2026-12-02' } });
  const unprobed = provider('local');

  it('hides them from the catalog list, whatever the filters', () => {
    expect(visibleProviders([down, up, unprobed], filters).map((p) => p.id)).toEqual(['up', 'local']);
    expect(visibleProviders([down, up], { ...filters, query: 'down' })).toEqual([]);
    expect([down, up, unprobed].map(isDisabled)).toEqual([true, false, false]);
  });

  it('explains a connection to one', () => {
    expect(disabledNotice(down)).toBe(
      'DOWN is disabled: it failed the nightly check on 2026-12-01 (HTTP 404). Requests skip it until it passes again.',
    );
    expect(disabledNotice(up)).toBeUndefined();
    expect(disabledNotice(undefined)).toBeUndefined();
  });
});
