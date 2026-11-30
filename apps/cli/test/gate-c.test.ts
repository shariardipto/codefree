// SPDX-License-Identifier: Apache-2.0
// Gate C, on the CLI side (doc/11-roadmap.md; e2e/gate-c runs these). The key and the pinned `coding` profile are
// added on the web and synced to a CI machine, which signs in, unlocks and runs the agent headless on the sample
// repo. The model is the scripted fixture behind Groq (AGENTS.md: tests never call live providers).
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Script, scriptedModel } from '@codefree/agent/testing';
import { importVaultKey } from '@codefree/crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { openWorkspace } from '../src/agent/workspace.js';
import { ExitCode } from '../src/index.js';
import { createWorld, PASSPHRASE } from './harness.js';

const world = createWorld();
const GATE_C = fileURLToPath(new URL('../../../e2e/gate-c/', import.meta.url));
const script = JSON.parse(readFileSync(join(GATE_C, 'fixtures/fix-cart.json'), 'utf8')) as Script;
const repo = mkdtempSync(join(tmpdir(), 'codefree-gate-c-'));
afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
  world.close();
});

const testsPass = async () =>
  (await (await openWorkspace(repo)).exec('node --test', { timeoutMs: 60_000 })).code === 0;

describe('Gate C', () => {
  it("C1.1 terminal: `codefree run --json` makes the sample repo's failing test pass with synced keys and a pinned profile", async () => {
    const webToken = await world.seedAccount('u-gate-c', 'gate-c@example.com');
    const vault = await world.createAccountVault('u-gate-c', webToken);
    await world.addFromWeb(webToken, {
      key: await importVaultKey(vault.vaultKey),
      userId: 'u-gate-c',
      keyVersion: 1,
    });
    const model = scriptedModel(script);
    const ci = world.device({ webToken, interactive: false, stdin: `${PASSPHRASE}\n`, model: model.fetch });
    expect(await ci.run('login', '--name', 'ci', '--passphrase-stdin', '--json')).toBe(ExitCode.ok);
    expect(await ci.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await ci.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
    expect(ci.io.json()).toEqual([expect.objectContaining({ name: 'coding', mode: 'pinned' })]);

    cpSync(join(GATE_C, 'sample-repo'), repo, { recursive: true });
    expect(await testsPass()).toBe(false);
    ci.io.stdout.length = 0;
    const code = await ci.run(
      'run',
      script.task,
      '--cwd',
      repo,
      '--allow-edits',
      '--allow-commands',
      'safe',
      '--json',
    );
    const lines = ci.io.stdout.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(code, JSON.stringify(lines.at(-1))).toBe(ExitCode.ok);
    expect(lines[0]).toMatchObject({ type: 'session', session: { model: 'codefree/coding' } });
    expect(lines.at(-1)).toEqual({ type: 'done', reason: 'completed' });
    expect(await testsPass()).toBe(true);
    expect(model.turnsPlayed()).toBe(script.turns.length);
  }, 120_000);
});
