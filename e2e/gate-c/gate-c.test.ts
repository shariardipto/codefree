// SPDX-License-Identifier: Apache-2.0
// Gate C (doc/11-roadmap.md). A check stays `it.todo` until its task lands; never delete a check.
// The agent's model is the scripted fixture (fixtures/fix-cart.json through lib/scripted-model.ts): Gate C never needs
// live keys. Run it with `pnpm gate:c`.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { complete, stream } from '@codefree/adapters';
import { afterAll, describe, expect, it } from 'vitest';
import { runCheck } from '../lib/run.js';
import { type Script, scriptedModel } from '../lib/scripted-model.js';

const MINUTES = 60_000;
/** The extension's Gate C file: its agent drives the real CLI through `serve --stdio`. */
const vscodeGate = (pattern: string) =>
  runCheck('pnpm', [
    '--filter',
    '@codefree/vscode',
    'exec',
    'vitest',
    'run',
    'test/gate-c.test.ts',
    '-t',
    pattern,
  ]);
/** The CLI's end-to-end Gate C file, limited to some of its checks. */
const cliGate = (pattern: string) =>
  runCheck('pnpm', [
    '--filter',
    '@codefree/cli',
    'exec',
    'vitest',
    'run',
    'test/gate-c.test.ts',
    '-t',
    pattern,
  ]);

const here = new URL('.', import.meta.url);
const script = JSON.parse(readFileSync(new URL('fixtures/fix-cart.json', here), 'utf8')) as Script;
const work: string[] = [];
afterAll(() => {
  for (const dir of work) rmSync(dir, { recursive: true, force: true });
});

/** A fresh copy of the sample repo, as the agent gets it. */
function sampleRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codefree-gate-c-'));
  work.push(dir);
  cpSync(new URL('sample-repo', here), dir, { recursive: true });
  return dir;
}
const testsPass = (dir: string) =>
  spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8' }).status === 0;

describe('Gate C', () => {
  it(
    "C1.1 terminal: `codefree run --json` makes the sample repo's failing test pass with synced keys and a pinned profile (P2-04, P2-05)",
    () => {
      const r = cliGate('C1\\.1');
      expect(r.code, r.tail).toBe(0);
    },
    5 * MINUTES,
  );
  it(
    'C1.2 VS Code: the same task succeeds from the extension (P2-06, P2-07)',
    () => {
      const r = vscodeGate('C1\\.2');
      expect(r.code, r.tail).toBe(0);
    },
    10 * MINUTES,
  );
  it(
    'C2 VS Code shows the diff, and Undo all restores the files (P2-07)',
    () => {
      // C2 reviews what C1.2 changed, so both run.
      const r = vscodeGate('C1?\\.?2\\b');
      expect(r.code, r.tail).toBe(0);
    },
    10 * MINUTES,
  );
  it(
    'C3 the agent engine contract tests (sessions, events, permissions) pass in the CLI and in VS Code (P2-02, P2-05, P2-06)',
    () => {
      // The CLI: the contract through `codefree serve --stdio` in-process, over a line pipe.
      const cli = runCheck('pnpm', [
        '--filter',
        '@codefree/cli',
        'exec',
        'vitest',
        'run',
        'test/agent-commands.test.ts',
        '-t',
        'AgentEngine',
      ]);
      expect(cli.code, cli.tail).toBe(0);
      // VS Code: the contract through the extension's client, against the CLI as a separate process.
      const vscode = vscodeGate('C3');
      expect(vscode.code, vscode.tail).toBe(0);
    },
    15 * MINUTES,
  );

  it('harness: the sample repo starts with a failing test, and the script fixes it', () => {
    const dir = sampleRepo();
    expect(testsPass(dir)).toBe(false);
    // The script's edit, applied by hand: it must be the fix, or the gate would prove nothing.
    const edit = script.turns.flatMap((t) => t.tool_calls ?? []).find((c) => c.name === 'edit_file');
    const args = edit?.arguments as { path: string; old_text: string; new_text: string };
    const file = join(dir, args.path);
    const before = readFileSync(file, 'utf8');
    expect(before).toContain(args.old_text);
    writeFileSync(file, before.replace(args.old_text, args.new_text));
    expect(testsPass(dir)).toBe(true);
  });

  it('harness: the scripted model plays its turns as the adapters read them, plain and streamed', async () => {
    const model = scriptedModel(script);
    const endpoint = {
      protocol: 'openai-chat' as const,
      baseUrl: 'https://scripted.test/v1',
      auth: { type: 'none' as const },
    };
    const request = {
      model: script.model,
      system: [],
      messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: script.task }] }],
      stream: false,
    };
    const first = await complete(endpoint, request, { fetch: model.fetch });
    expect(first.content).toContainEqual(
      expect.objectContaining({ type: 'tool_call', name: 'read_file', arguments: '{"path":"src/cart.js"}' }),
    );
    const events = [];
    for await (const event of stream(endpoint, request, { fetch: model.fetch })) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'finish', stopReason: 'tool_use' });
    expect(model.requests).toHaveLength(2);
  });
});
