// SPDX-License-Identifier: Apache-2.0
// Local mode and the merge on first sign-in (doc/05-accounts-sync.md, local mode; doc/06-crypto.md, keys).
import { serverSchema } from '@codefree/db';
import { clientSchema } from '@codefree/db/client';
import { afterAll, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/index.js';
import type { Item } from '../src/merge.js';
import { countWrites, describeCounts, mergeWrites, planMerge } from '../src/merge.js';
import { createWorld, GROQ_KEY, PASSPHRASE } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

const serverRows = async (userId: string) =>
  (await world.deps.db.select().from(serverSchema.syncItem)).filter((r) => r.userId === userId);

const profilesByName = (list: Array<{ name: string; models: string[] }>) =>
  Object.fromEntries(list.map((p) => [p.name, p.models]));

describe('local mode', () => {
  it('a machine set up without an account signs in, merges, and a second machine uses what it made', async () => {
    const webToken = await world.seedAccount('u10', 'lin@example.com');
    await world.createAccountVault('u10', webToken);
    const a = world.device({ webToken, answers: [PASSPHRASE, 'y'] });

    // No account: the key is kept under this machine's local master key, and chat works.
    a.io.stdin = `${GROQ_KEY}\n`;
    expect(await a.run('providers', 'add', 'groq', '--key-stdin', '--json')).toBe(ExitCode.ok);
    expect(await a.run('profiles', 'add', 'coding', '--model', 'qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await a.run('chat', 'offline', 'first', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ route: 'groq/qwen-coder', text: 'echo: offline first' });
    expect(await a.services.secrets.get('local-master-key')).toBeTruthy();
    expect((await a.db.select().from(clientSchema.credential)).map((r) => r.keySource)).toEqual(['local']);
    expect(await a.run('doctor', '--json')).toBe(ExitCode.error); // memory-only secrets, as in every test
    expect(a.io.json()).toMatchObject({
      checks: expect.arrayContaining([{ check: 'vault', ok: true, detail: 'local mode (no account)' }]),
    });

    // Sign in: unlock, confirm the upload, re-encrypt under the vault key and push.
    expect(await a.run('login', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual({
      signed_in: true,
      email: 'lin@example.com',
      server: 'http://api.test',
      vault: 'unlocked',
      merged: { connections: 1, profiles: 1, aliases: 0, already: 0 },
    });
    expect(a.io.asked).toEqual([
      'Vault passphrase: ',
      'Upload 1 connection and 1 profile from this machine to lin@example.com? [Y/n] ',
    ]);
    expect((await a.db.select().from(clientSchema.credential)).map((r) => r.keySource)).toEqual(['vault']);
    expect(await a.run('sync', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ status: { state: 'idle' }, pending: 0, unreadable: 0 });
    expect(await a.run('chat', 'signed', 'in', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ text: 'echo: signed in' });

    // The server holds the connection, its key and the profile, as ciphertext only.
    const rows = await serverRows('u10');
    expect(rows.filter((r) => !r.deleted)).toHaveLength(3);
    expect(JSON.stringify(rows)).not.toContain(GROQ_KEY);
    expect(JSON.stringify(rows)).not.toContain('qwen-coder');

    // A second machine signs in, syncs and chats with the key the first one made offline.
    const b = world.device({ webToken, interactive: false, stdin: `${PASSPHRASE}\n` });
    expect(await b.run('login', '--passphrase-stdin', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).not.toHaveProperty('merged');
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ pending: 0, unreadable: 0 });
    expect(await b.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([expect.objectContaining({ provider: 'groq', keys: ['…mnop'] })]);
    expect(await b.run('chat', 'from', 'b', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ route: 'groq/qwen-coder', text: 'echo: from b' });

    // Signing out goes back to local mode: the account's items stay here, encrypted and hidden.
    expect(await a.run('logout')).toBe(ExitCode.ok);
    expect(await a.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual([]);
  });

  it('leaves out what the account already has, and settles conflicts with --prefer', async () => {
    const webToken = await world.seedAccount('u11', 'kai@example.com');
    await world.createAccountVault('u11', webToken);
    const a = world.device({ webToken, interactive: false, stdin: `${PASSPHRASE}\n` });
    expect(await a.run('login', '--passphrase-stdin')).toBe(ExitCode.ok);
    a.io.stdin = `${GROQ_KEY}\n`;
    expect(await a.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await a.run('profiles', 'add', 'coding', '--model', 'qwen-coder')).toBe(ExitCode.ok);

    // Offline, another machine adds the same key, a different `coding` and a new profile.
    const l = world.device({ webToken, interactive: false, stdin: `${GROQ_KEY}\n` });
    expect(await l.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await l.run('profiles', 'add', 'coding', '--model', 'llama-3.3-70b')).toBe(ExitCode.ok);
    expect(await l.run('profiles', 'add', 'fast', '--model', 'llama-3.3-70b')).toBe(ExitCode.ok);

    // Outside a terminal, a merge needs --merge; that is checked before the browser step.
    l.io.stdin = `${PASSPHRASE}\n`;
    expect(await l.run('login', '--passphrase-stdin', '--json')).toBe(ExitCode.usage);
    expect(l.io.json()).toMatchObject({ error: { code: 'merge_required' } });
    expect(l.io.stderr.join('\n')).not.toContain('confirm the code');
    expect(await l.run('login', '--passphrase-stdin', '--merge', '--prefer', 'nope')).toBe(ExitCode.usage);

    expect(await l.run('login', '--passphrase-stdin', '--merge', '--prefer', 'local', '--json')).toBe(
      ExitCode.ok,
    );
    expect(l.io.json()).toMatchObject({ merged: { connections: 0, profiles: 2, aliases: 0, already: 1 } });

    // The first machine sees one groq connection, and this machine's profiles.
    expect(await a.run('sync', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ pending: 0, unreadable: 0 });
    expect(await a.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(a.io.json<unknown[]>()).toHaveLength(1);
    expect(await a.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
    expect(profilesByName(a.io.json())).toEqual({ coding: ['llama-3.3-70b'], fast: ['llama-3.3-70b'] });
    expect(await a.run('chat', 'hi', '--model', 'codefree/fast', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ route: 'groq/llama-3.3-70b' });
    expect((await serverRows('u11')).filter((r) => !r.deleted)).toHaveLength(4);
  });

  it('a declined upload, or an account with no vault, cancels sign-in and keeps local mode as it was', async () => {
    const webToken = await world.seedAccount('u12', 'mo@example.com');
    await world.createAccountVault('u12', webToken);
    const l = world.device({ webToken, answers: [PASSPHRASE, 'n'], stdin: `${GROQ_KEY}\n` });
    expect(await l.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await l.run('login', '--json')).toBe(ExitCode.error);
    expect(l.io.json()).toMatchObject({ error: { code: 'merge_declined' } });
    expect(await l.run('whoami')).toBe(ExitCode.authRequired);
    expect(await l.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(l.io.json()).toEqual([expect.objectContaining({ provider: 'groq', keys: ['…mnop'] })]);
    expect(await l.run('chat', 'still', 'local', '--model', 'groq/qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await serverRows('u12')).toEqual([]);

    // Had sign-in stopped half way (a session, items still under the local key), sync waits for the merge.
    await l.services.secrets.set('session', 'interrupted');
    expect(await l.run('sync', '--json')).toBe(ExitCode.authRequired);
    expect(l.io.json()).toMatchObject({ error: { code: 'merge_pending' } });
    await l.services.secrets.delete('session');

    const bare = await world.seedAccount('u13', 'nv@example.com'); // never set a vault passphrase
    const n = world.device({ webToken: bare, stdin: `${GROQ_KEY}\n` });
    expect(await n.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await n.run('login', '--json')).toBe(ExitCode.error);
    expect(n.io.json()).toMatchObject({ error: { code: 'no_vault' } });
    expect(await n.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(n.io.json<unknown[]>()).toHaveLength(1);
  });
});

describe('planMerge', () => {
  const conn = (itemId: string, provider = 'groq'): Item => ({
    itemId,
    kind: 'connection',
    data: { provider, label: provider, models: [] },
  });
  const cred = (itemId: string, connection_id: string, secret: string): Item => ({
    itemId,
    kind: 'credential',
    data: { connection_id, secret, hint: '…' },
  });
  const profile = (itemId: string, name: string, connection_id: string | null, model = 'm'): Item => ({
    itemId,
    kind: 'profile',
    data: { name, mode: 'pinned', models: [{ model, connection_id }] },
  });
  const alias = (itemId: string, name: string, target: string): Item => ({
    itemId,
    kind: 'alias',
    data: { name, target_kind: 'profile', target },
  });

  it('matches connections by provider, URL and key, and points profiles at the account copy', () => {
    const account = [
      conn('A1'),
      cred('A2', 'A1', 'k1'),
      profile('A3', 'coding', 'A1'),
      alias('A4', 'x', 'coding'),
    ];
    const local = [
      conn('L1'),
      cred('L2', 'L1', 'k1'), // same key: already there
      conn('L3'),
      cred('L4', 'L3', 'k2'), // another key: new
      profile('L5', 'coding', 'L1'), // the same once L1 → A1
      profile('L6', 'fast', 'L1'),
      alias('L7', 'x', 'fast'), // same name, other target
    ];
    const plan = planMerge(local, account);
    expect(plan.same).toBe(2);
    expect(plan.uploads.map((i) => i.itemId)).toEqual(['L3', 'L4', 'L6']);
    expect(plan.uploads[2]).toMatchObject({ data: { models: [{ model: 'm', connection_id: 'A1' }] } });
    expect(plan.conflicts.map((c) => [c.kind, c.name])).toEqual([['alias', 'x']]);

    const keepLocal = mergeWrites(plan, () => true);
    expect(keepLocal.at(-1)).toMatchObject({ itemId: 'A4', kind: 'alias', data: { target: 'fast' } });
    expect(mergeWrites(plan, () => false)).toHaveLength(3);
    expect(describeCounts(countWrites(keepLocal))).toBe('1 connection, 1 profile and 1 alias');
    expect(describeCounts(countWrites([]))).toBe('nothing');
  });
});
