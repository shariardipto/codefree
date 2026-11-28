// SPDX-License-Identifier: Apache-2.0
// Shared Vitest config for runtime-neutral packages (R6): every test runs in Node and in workerd.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig, type TestProjectInlineConfiguration } from 'vitest/config';

export const TEST_INCLUDE = ['test/**/*.test.ts', 'src/**/*.test.ts'];

/** Compatibility date for workerd test runs. Keep in step with deploy/wrangler.jsonc. */
export const WORKERD_COMPATIBILITY_DATE = '2026-11-20';

export function neutralProjects(
  options: { workerdExclude?: string[] } = {},
): TestProjectInlineConfiguration[] {
  return [
    { extends: true, test: { name: 'node', environment: 'node', include: TEST_INCLUDE } },
    {
      extends: true,
      plugins: [
        cloudflareTest({
          miniflare: { compatibilityDate: WORKERD_COMPATIBILITY_DATE, compatibilityFlags: [] },
        }),
      ],
      test: { name: 'workerd', include: TEST_INCLUDE, exclude: options.workerdExclude ?? [] },
    },
  ];
}

export function neutralConfig() {
  return defineConfig({ test: { projects: neutralProjects() } });
}
