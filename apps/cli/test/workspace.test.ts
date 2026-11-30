// SPDX-License-Identifier: Apache-2.0
// The agent's Workspace on disk (doc/10-security.md: agent damage): nothing reaches outside the root, commands stop
// on time and on cancel without seeing Codefree's own variables, and undo restores files byte for byte. The agent
// contract runs over it too.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { PathError, UndoJournal } from '@codefree/agent';
import { agentEngineContract, FakeEngine } from '@codefree/agent/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { type DiskWorkspace, openWorkspace } from '../src/agent/workspace.js';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
function tempDir(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'codefree-ws-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** A directory link: a junction on Windows (no admin rights needed), a symlink elsewhere. */
function linkDir(target: string, at: string) {
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
}

describe('the workspace on disk', () => {
  it('reads, writes and lists inside the root, skipping .git, node_modules and links', async () => {
    const root = tempDir({
      'src/a.ts': 'a',
      '.git/config': 'x',
      'node_modules/p/index.js': 'x',
      'README.md': 'r',
    });
    linkDir(tempDir({ 'other.txt': 'o' }), join(root, 'linked'));
    const ws = await openWorkspace(root);
    expect(await ws.list()).toEqual(['README.md', 'src/a.ts']);
    expect(await ws.readText('src/a.ts')).toBe('a');
    expect(await ws.readText('src/missing.ts')).toBeUndefined();
    await ws.writeBytes('src/deep/new.ts', new TextEncoder().encode('new'));
    expect(readFileSync(join(root, 'src/deep/new.ts'), 'utf8')).toBe('new');
    await ws.remove('src/deep/new.ts');
    expect(readdirSync(join(root, 'src/deep'))).toEqual([]);
  });

  it('refuses paths and links that lead outside the root', async () => {
    const outside = tempDir({ 'secret.txt': 'outside' });
    const root = tempDir({ 'a.txt': 'a' });
    linkDir(outside, join(root, 'escape'));
    const ws = await openWorkspace(root);
    for (const path of ['../a.txt', join(outside, 'secret.txt'), 'escape/secret.txt', 'escape/new.txt'])
      await expect(ws.readText(path), path).rejects.toThrow(PathError);
    await expect(ws.writeBytes('escape/planted.txt', new Uint8Array([1]))).rejects.toThrow(PathError);
    expect(readdirSync(outside)).toEqual(['secret.txt']);
  });

  it('runs commands in the root, stops them on time and on cancel, and hides CODEFREE_* variables', async () => {
    const ws = await openWorkspace(tempDir());
    const ok = await ws.exec('node -e "console.log(process.cwd())"', { timeoutMs: 10_000 });
    expect(ok.code).toBe(0);
    expect(relative(ws.root, ok.output.trim())).toBe('');

    process.env.CODEFREE_TEST_SECRET = 'hunter2';
    try {
      const env = await ws.exec('node -e "console.log(process.env.CODEFREE_TEST_SECRET || \'hidden\')"', {
        timeoutMs: 10_000,
      });
      expect(env.output.trim()).toBe('hidden');
    } finally {
      delete process.env.CODEFREE_TEST_SECRET;
    }

    const started = Date.now();
    const slow = await ws.exec('node -e "setTimeout(() => {}, 60000)"', { timeoutMs: 500 });
    expect(slow).toMatchObject({ code: null, timedOut: true });
    expect(Date.now() - started).toBeLessThan(15_000);

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const cancelled = await ws.exec('node -e "setTimeout(() => {}, 60000)"', {
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    expect(cancelled).toMatchObject({ code: null, timedOut: false });

    const failing = await ws.exec('node -e "process.exit(3)"', { timeoutMs: 10_000 });
    expect(failing.code).toBe(3);
  }, 60_000);

  it('undoes changes byte for byte, binary files included', async () => {
    const binary = Uint8Array.from({ length: 256 }, (_, i) => i);
    const root = tempDir();
    writeFileSync(join(root, 'image.bin'), binary);
    writeFileSync(join(root, 'crlf.txt'), 'line one\r\nline two\r\n');
    const ws = await openWorkspace(root);
    const journal = new UndoJournal();
    for (const path of ['image.bin', 'crlf.txt', 'created.txt']) {
      await journal.record(ws, path);
      await ws.writeBytes(path, new TextEncoder().encode('changed'));
    }
    expect(await journal.undoAll(ws)).toEqual(['created.txt', 'crlf.txt', 'image.bin']);
    expect(new Uint8Array(readFileSync(join(root, 'image.bin')))).toEqual(binary);
    expect(readFileSync(join(root, 'crlf.txt'), 'utf8')).toBe('line one\r\nline two\r\n');
    expect(() => statSync(join(root, 'created.txt'))).toThrow();
  });
});

// The same contract the memory workspace passes, now on disk.
agentEngineContract('reference engine on disk', async ({ files, turns }) => {
  const root = tempDir(files);
  const ws: DiskWorkspace = await openWorkspace(root);
  return {
    engine: new FakeEngine(turns, ws),
    workspace: ws.root,
    files: async () => {
      const out: Record<string, string> = {};
      for (const path of await ws.list()) out[path] = (await ws.readText(path)) ?? '';
      return out;
    },
  };
});
