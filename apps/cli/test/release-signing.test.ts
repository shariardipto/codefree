// SPDX-License-Identifier: Apache-2.0
// Windows signing in release.yml (doc/09-hosting.md, signing; Q9): SignPath signs the CLI binaries before the
// checksums, packages and attestations are made from them, and the desktop app before its installer, then the
// installer before it's tested and attested. Until SignPath is set up, every signing step is skipped with a warning;
// dry runs use the test-signing policy.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8');

/** One job's text: from `  <name>:` to the next job. */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, name).toBeGreaterThan(-1);
  const next = workflow.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
  return workflow.slice(start, next === -1 ? undefined : start + 1 + next);
}

function inOrder(text: string, steps: string[]) {
  const at = steps.map((step) => text.indexOf(`- name: ${step}\n`));
  for (const [i, step] of steps.entries()) expect(at[i], step).toBeGreaterThan(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
}

describe('Windows signing in release.yml', () => {
  it('signs the CLI binaries before anything is made from them', () => {
    inOrder(job('build'), [
      'Build the binaries',
      'Signing configured?',
      'Upload the Windows binaries for signing',
      'Sign the Windows binaries (SignPath)',
      'Use the signed Windows binaries',
      'Smoke-test the Linux binary',
      'Package',
      'Checksums',
      'Sigstore attestations',
    ]);
  });

  it('signs the desktop app before its installer, and the installer before it is tested and attested', () => {
    inOrder(job('desktop'), [
      'Package',
      'Signing configured?',
      'Sign codefree.exe (SignPath)',
      'Use the signed codefree.exe',
      'The Windows installer',
      'Sign the installer (SignPath)',
      'Use the signed installer',
      'Smoke-test the packaged app',
      'Sigstore attestation',
    ]);
  });

  it('skips signing with a warning until SignPath is set up, and test-signs dry runs', () => {
    expect(workflow.match(/SignPath isn't set up yet \(Q9\)/g)).toHaveLength(2);
    const requests = workflow.split('uses: signpath/github-action-submit-signing-request@v3').slice(1);
    expect(requests).toHaveLength(3);
    for (const step of workflow.split('\n      - name: ').filter((s) => s.includes('signpath/github-action')))
      expect(step).toContain("if: steps.signpath.outputs.enabled == 'true'");
    for (const request of requests)
      expect(request).toContain(
        "signing-policy-slug: ${{ env.PUBLISH == 'true' && (vars.SIGNPATH_RELEASE_POLICY || 'release-signing') || " +
          "(vars.SIGNPATH_TEST_POLICY || 'test-signing') }}",
      );
  });
});
