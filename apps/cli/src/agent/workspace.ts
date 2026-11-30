// SPDX-License-Identifier: Apache-2.0
// The agent's Workspace on disk (packages/agent/src/workspace.ts; doc/10-security.md: agent damage). REVIEW
// REQUIRED.
//   - Paths: workspacePath() first, then the real path of the deepest existing part must be inside the root's real
//     path, so a symlink or junction can't lead outside it.
//   - list(): skips .git, node_modules, build output and every symlink.
//   - exec(): the platform shell in the root, with a timeout and cancel that stop the whole process tree, and an
//     environment without Codefree's own variables (CODEFREE_*: passphrases, tokens).
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { type ExecResult, PathError, type Workspace, workspacePath } from '@codefree/agent';

const IGNORED = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
]);
const MAX_FILES = 20_000;
const MAX_OUTPUT = 1_000_000;

const decoder = new TextDecoder();
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

export async function openWorkspace(root: string): Promise<DiskWorkspace> {
  return new DiskWorkspace(await realpath(resolve(root)));
}

export class DiskWorkspace implements Workspace {
  /** `root` must already be a real path (openWorkspace does that). */
  constructor(readonly root: string) {}

  private inside(path: string): boolean {
    return path === this.root || path.startsWith(this.root.endsWith(sep) ? this.root : this.root + sep);
  }

  /** The absolute path, once no symlink along it leads outside the workspace. */
  private async resolve(path: string): Promise<string> {
    const relative = workspacePath(path);
    const absolute = resolve(this.root, ...relative.split('/'));
    let probe = absolute;
    for (;;) {
      try {
        const real = await realpath(probe);
        if (!this.inside(real)) throw new PathError(`${relative} leads outside the workspace.`);
        return absolute;
      } catch (error) {
        if (error instanceof PathError) throw error;
        if (!missing(error)) throw error;
        const parent = dirname(probe);
        if (parent === probe) throw new PathError(`${relative} is outside the workspace.`);
        probe = parent; // not there yet: check the deepest part that is
      }
    }
  }

  async readBytes(path: string): Promise<Uint8Array | undefined> {
    const file = await this.resolve(path);
    try {
      return new Uint8Array(await readFile(file));
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  async readText(path: string): Promise<string | undefined> {
    const bytes = await this.readBytes(path);
    return bytes === undefined ? undefined : decoder.decode(bytes);
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    const file = await this.resolve(path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }

  async remove(path: string): Promise<void> {
    await rm(await this.resolve(path), { force: true });
  }

  async list(): Promise<string[]> {
    const files: string[] = [];
    const walk = async (dir: string, prefix: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (files.length >= MAX_FILES) return;
        if (entry.isSymbolicLink()) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!IGNORED.has(entry.name)) await walk(resolve(dir, entry.name), rel);
        } else if (entry.isFile()) files.push(rel);
      }
    };
    await walk(this.root, '');
    return files.sort();
  }

  exec(command: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<ExecResult> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^CODEFREE_/i.test(name)));
    return new Promise((done) => {
      const child = spawn(command, {
        cwd: this.root,
        env,
        shell: true,
        // Its own process group on POSIX, so a stop takes the whole tree.
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      let timedOut = false;
      let stopped = false;
      const add = (chunk: Buffer) => {
        output += chunk.toString('utf8');
        if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
      };
      child.stdout?.on('data', add);
      child.stderr?.on('data', add);
      const stop = () => {
        if (stopped || child.pid === undefined) return;
        stopped = true;
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, options.timeoutMs);
      const onAbort = () => stop();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) stop();
      const finish = (code: number | null) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        done({ code: stopped ? null : code, output, timedOut });
      };
      child.on('error', (error) => {
        output += String(error);
        finish(127);
      });
      child.on('close', (code) => finish(code));
    });
  }
}
