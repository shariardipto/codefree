// SPDX-License-Identifier: Apache-2.0
// The free list's files (registry/free), read from disk, so this runs on Node only.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { FreeRuleSchema } from '../src/index.js';

describe('registry/free', () => {
  const dir = new URL('../../../registry/free/', import.meta.url);
  const providers = new URL('../../../registry/providers/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.yaml'));

  it.each(files)('%s fits the schema, names a known provider and was checked by today', (file) => {
    const rule = FreeRuleSchema.parse(parse(readFileSync(new URL(file, dir), 'utf8')));
    expect(readdirSync(providers)).toContain(file);
    // Checked by tomorrow in UTC, so a list written today in any time zone passes.
    expect(rule.checked <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)).toBe(true);
  });
});
