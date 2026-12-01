// SPDX-License-Identifier: Apache-2.0
// The first sign-in (doc/05-accounts-sync.md; ADR-041, ADR-042, ADR-049): a machine an older version set up without an
// account brings that setup into the account when it signs in, keys included, with no passphrase and no question.
// Signed out, commands stop (ADR-049), so the older setup is made here by the command code directly, as before.
import { serverSchema } from '@codefree/db';
import { clientSchema } from '@codefree/db/client';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/args.js';
import { profiles, providers } from '../src/commands/data.js';
import { ExitCode } from '../src/index.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

/** What an older version did signed out: `providers add` or `profiles add`, kept on the machine only. */
async function before(device: ReturnType<typeof world.device>, ...argv: string[]) {
  const args = parseArgs(argv);
  const [command, action, target] = args.positionals;
  const ctx = { services: device.services, args };
  await (command === 'providers' ? providers : profiles)(ctx, action, target);
}

const profilesByName = (list: Array<{ name: string; models: string[] }>) =>
  Object.fromEntries(list.map((p) => [p.name, p.models]));

describe('local mode', () => {
  it('a machine set up without an account signs in, brings its setup along, and a second machine uses it', async () => {
    const webToken = await world.seedAccount('u10', 'lin@example.com');
    const a = world.device({ webToken });

    // An older version's setup: the key is kept under this machine's local master key.
    a.io.stdin = `${GROQ_KEY}\n`;
    await before(a, 'providers', 'add', 'groq', '--key-stdin');
    await before(a, 'profiles', 'add', 'coding', '--model', 'qwen-coder');
    expect(await a.services.secrets.get('local-master-key')).toBeTruthy();
    expect((await a.db.select().from(clientSchema.credential)).map((r) => r.keySource)).toEqual(['local']);
    // Signed out, nothing else works now (ADR-049).
    expect(await a.run('chat', 'offline', 'first', '--model', 'codefree/coding', '--json')).toBe(
      ExitCode.authRequired,
    );
    expect(a.io.json()).toMatchObject({ error: { code: 'auth_required' } });

    // Sign in: the browser step only. The setup made here joins the account.
    expect(await a.run('login', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toEqual({
      signed_in: true,
      email: 'lin@example.com',
      server: 'http://api.test',
      merged: { connections: 1, profiles: 1, aliases: 0, mcp_servers: 0, already: 0 },
    });
    expect(a.io.asked).toEqual([]);
    expect(await a.run('chat', 'signed', 'in', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ text: 'echo: signed in' });

    // The account holds the connection and the profile; the key only sealed (ADR-041).
    const [settings] = await world.deps.db
      .select()
      .from(serverSchema.userSettings)
      .where(eq(serverSchema.userSettings.userId, 'u10'));
    expect(settings?.document).toContain('qwen-coder');
    expect(settings?.document).not.toContain(GROQ_KEY);
    const keys = await world.deps.db
      .select()
      .from(serverSchema.providerKey)
      .where(eq(serverSchema.providerKey.userId, 'u10'));
    expect(keys).toHaveLength(1);
    expect(JSON.stringify(keys)).not.toContain(GROQ_KEY);

    // A second machine signs in and chats with the key the first one added offline.
    const b = world.device({ webToken, interactive: false });
    expect(await b.run('login', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).not.toHaveProperty('merged');
    expect(await b.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toEqual([expect.objectContaining({ provider: 'groq', keys: ['…mnop'] })]);
    expect(await b.run('chat', 'from', 'b', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ route: 'groq/qwen-coder', text: 'echo: from b' });

    // Signing out takes the account's settings and keys off this machine, and commands stop.
    expect(await a.run('logout')).toBe(ExitCode.ok);
    expect(await a.run('providers', 'list', '--json')).toBe(ExitCode.authRequired);
    expect(await a.db.select().from(clientSchema.credential)).toEqual([]);
  });

  it('leaves out what the account already has, and keeps the account’s copy unless --prefer local', async () => {
    const webToken = await world.seedAccount('u11', 'kai@example.com');
    const a = world.device({ webToken, interactive: false });
    expect(await a.run('login')).toBe(ExitCode.ok);
    a.io.stdin = `${GROQ_KEY}\n`;
    expect(await a.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await a.run('profiles', 'add', 'coding', '--model', 'qwen-coder')).toBe(ExitCode.ok);

    // Offline, another machine adds the same provider, a different `coding` and a new profile.
    const l = world.device({ webToken, interactive: false, stdin: `${GROQ_KEY}\n` });
    await before(l, 'providers', 'add', 'groq', '--key-stdin');
    await before(l, 'profiles', 'add', 'coding', '--model', 'llama-3.3-70b');
    await before(l, 'profiles', 'add', 'fast', '--model', 'llama-3.3-70b');

    // A wrong --prefer is caught before the browser step.
    expect(await l.run('login', '--prefer', 'nope')).toBe(ExitCode.usage);
    expect(l.io.stderr.join('\n')).not.toContain('confirm the code');

    expect(await l.run('login', '--prefer', 'local', '--json')).toBe(ExitCode.ok);
    expect(l.io.json()).toMatchObject({
      merged: { connections: 0, profiles: 2, aliases: 0, mcp_servers: 0, already: 1 },
    });

    // The first machine sees one Groq connection, and this machine's profiles.
    expect(await a.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await a.run('providers', 'list', '--json')).toBe(ExitCode.ok);
    expect(a.io.json<unknown[]>()).toHaveLength(1);
    expect(await a.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
    expect(profilesByName(a.io.json())).toEqual({ coding: ['llama-3.3-70b'], fast: ['llama-3.3-70b'] });
    expect(await a.run('chat', 'hi', '--model', 'codefree/fast', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({ route: 'groq/llama-3.3-70b' });

    // Without --prefer, the account's `coding` stays.
    const m = world.device({ webToken, interactive: false, stdin: `${GROQ_KEY}\n` });
    await before(m, 'profiles', 'add', 'coding', '--model', 'qwen-coder');
    expect(await m.run('login', '--json')).toBe(ExitCode.ok);
    expect(m.io.json()).toMatchObject({ merged: { profiles: 0, already: 1 } });
    expect(await m.run('profiles', 'list', '--json')).toBe(ExitCode.ok);
    expect(profilesByName(m.io.json())).toMatchObject({ coding: ['llama-3.3-70b'] });
  });
});
