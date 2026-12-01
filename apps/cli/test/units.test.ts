// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { flag, flagAll, has, parseArgs } from '../src/args.js';
import { CliError } from '../src/errors.js';
import { chooseSecretStore, type Exec, FileSecretStore, KeychainSecretStore } from '../src/secrets.js';

describe('parseArgs', () => {
  it('reads positionals, booleans, --k v, --k=v and repeated flags', () => {
    const args = parseArgs([
      'profiles',
      'add',
      'coding',
      '--model',
      'a',
      '--model=b',
      '--json',
      '--mode',
      'auto',
      '--',
      '--not-a-flag',
    ]);
    expect(args.positionals).toEqual(['profiles', 'add', 'coding', '--not-a-flag']);
    expect(flagAll(args, 'model')).toEqual(['a', 'b']);
    expect(flag(args, 'mode')).toBe('auto');
    expect(has(args, 'json')).toBe(true);
    expect(has(args, 'force')).toBe(false);
  });

  it('refuses a value flag without a value', () => {
    expect(() => parseArgs(['login', '--server'])).toThrow(CliError);
    expect(() => parseArgs(['login', '--server', '--json'])).toThrow(/needs a value/);
  });
});

describe('secret stores', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('the file store round-trips, deletes, and is private to the user', async () => {
    dir = await mkdtemp(join(tmpdir(), 'codefree-secrets-'));
    const path = join(dir, 'nested', 'secrets.json');
    const store = new FileSecretStore(path);
    expect(await store.get('session')).toBeUndefined();
    await store.set('session', 'tok');
    await store.set('local-master-key', 'key');
    expect(await store.get('session')).toBe('tok');
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
    await store.delete('session');
    expect(await store.get('session')).toBeUndefined();
    expect(await store.get('local-master-key')).toBe('key');
  });

  it('the keychain store calls the OS tools, and the secret never appears in argv on Linux', async () => {
    const calls: Array<{ command: string; args: string[]; stdin?: string }> = [];
    const exec: Exec = async (command, args, stdin) => {
      calls.push({ command, args, ...(stdin === undefined ? {} : { stdin }) });
      return command === 'secret-tool' && args[0] === 'lookup' ? 'value\n' : '';
    };
    const linux = new KeychainSecretStore('linux', exec);
    await linux.set('session', 'super-secret');
    expect(await linux.get('session')).toBe('value');
    expect(calls[0]).toEqual({
      command: 'secret-tool',
      args: ['store', '--label=Codefree session', 'service', 'codefree', 'account', 'session'],
      stdin: 'super-secret',
    });
    const mac = new KeychainSecretStore('darwin', exec);
    await mac.delete('local-master-key');
    expect(calls.at(-1)).toEqual({
      command: 'security',
      args: ['delete-generic-password', '-s', 'codefree', '-a', 'local-master-key'],
    });
  });

  it('falls back to the file when no keychain tool works', async () => {
    const failing: Exec = async () => {
      throw new Error('not found');
    };
    expect((await chooseSecretStore({ platform: 'linux', exec: failing, filePath: 'x' })).kind).toBe('file');
    expect((await chooseSecretStore({ platform: 'win32', exec: failing, filePath: 'x' })).kind).toBe('file');
    const working: Exec = async () => '';
    expect((await chooseSecretStore({ platform: 'darwin', exec: working, filePath: 'x' })).kind).toBe(
      'keychain',
    );
  });
});
