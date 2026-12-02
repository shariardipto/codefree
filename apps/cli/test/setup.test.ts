// SPDX-License-Identifier: Apache-2.0
// setup, launch and autostart: what lands in each tool's config, checked by snapshot.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/index.js';
import { autostartPlan } from '../src/setup/commands.js';
import { applyJson, applyToml, applyYaml, lineDiff } from '../src/setup/writers.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

type Device = ReturnType<typeof world.device>;

/** Stable text for snapshots: tokens, the temp home and backup times vary per run. */
const stable = (text: string, home: string) =>
  text
    .replaceAll(home.replace(/\\/g, '/'), '~')
    .replaceAll(home, '~')
    .replace(/\\/g, '/')
    .replace(/cfk_[A-Za-z0-9_-]{43}/g, 'cfk_<token>')
    .replace(/codefree-backup-\d{8}T\d{6}/g, 'codefree-backup-<time>');

async function seed(d: Device, relative: string, content: string) {
  const path = join(d.home, relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}

const read = (d: Device, relative: string) => readFile(join(d.home, relative), 'utf8');

describe('config writers', () => {
  it('JSON: merges dotted paths and keeps everything else', () => {
    expect(applyJson('{"a":1,"env":{"KEEP":"x"}}', { 'env.NEW': 'y', 'b.c': 'z' })).toBe(
      '{\n  "a": 1,\n  "env": {\n    "KEEP": "x",\n    "NEW": "y"\n  },\n  "b": {\n    "c": "z"\n  }\n}\n',
    );
    expect(() => applyJson('{not json', {}, 'settings.json')).toThrow(/Can't read settings.json as JSON/);
  });

  it('TOML: sets top-level keys and replaces whole tables, leaving the rest alone', () => {
    const before =
      '# keep me\nmodel = "o3"\n\n[a]\nx = 1\n\n[t]\nold = "1"\n\n[t.sub]\ny = 2\n\n[z]\nq = "w"\n';
    expect(
      applyToml(before, { model: 'm', fresh: 'f' }, { t: { new: 'v', h: { Authorization: 'Bearer "q"' } } }),
    ).toBe(
      '# keep me\nmodel = "m"\nfresh = "f"\n\n[a]\nx = 1\n\n[z]\nq = "w"\n\n[t]\nnew = "v"\nh = { Authorization = "Bearer \\"q\\"" }\n',
    );
    expect(applyToml(undefined, { model: 'm' }, { t: { k: 'v' } })).toBe('model = "m"\n\n[t]\nk = "v"\n');
  });

  it('YAML: sets keys and replaces one list entry, keeping comments', () => {
    const before =
      '# models\nmodels:\n  - name: Local # mine\n    model: llama3\n  - name: Codefree x\n    model: old\n';
    const after = applyYaml(before, {
      set: { theme: 'dark' },
      list: { path: 'models', match: { name: 'Codefree x' }, item: { name: 'Codefree x', model: 'new' } },
    });
    expect(after).toContain('# models');
    expect(after).toContain('# mine');
    expect(after).toContain('model: new');
    expect(after).not.toContain('model: old');
    expect(after).toContain('theme: dark');
    expect(applyYaml('', { list: { path: 'models', match: { name: 'n' }, item: { name: 'n' } } })).toBe(
      'models:\n  - name: n\n',
    );
  });

  it('diffs show changed lines with a little context', () => {
    expect(lineDiff('a\nb\nc\nd\ne\nf\n', 'a\nb\nC\nd\ne\nf\n', 1)).toBe('  …\n  b\n- c\n+ C\n  d\n  …');
  });
});

describe('codefree setup', () => {
  it.each([
    ['claude-code', '.claude/settings.json', '{"permissions":{"allow":["Bash(ls)"]},"env":{"FOO":"bar"}}\n'],
    [
      'codex',
      '.codex/config.toml',
      '# my settings\nmodel = "o3"\napproval_policy = "on-request"\n\n[model_providers.other]\nname = "Other"\nbase_url = "https://other.example/v1"\n\n[model_providers.codefree]\nname = "old"\n\n[model_providers.codefree.http_headers]\nX = "y"\n\n[mcp_servers.files]\ncommand = "files"\n',
    ],
    [
      'continue',
      '.continue/config.yaml',
      'name: My config\n# my models\nmodels:\n  - name: Local\n    provider: ollama\n    model: llama3\n',
    ],
    ['aider', '.aider.conf.yml', '# aider settings\ndark-mode: true\nmodel: gpt-4o\n'],
  ])('%s: backs up the config and writes the gateway into it', async (tool, relative, existing) => {
    const d = world.device({ interactive: false });
    await seed(d, relative, existing);
    expect(await d.run('setup', tool, '--profile', 'coding', '--json')).toBe(ExitCode.ok);
    const result = d.io.json<{ path: string; backup: string; model: string }>();
    expect(result.model).toBe('codefree/coding');
    expect(stable(await read(d, relative), d.home)).toMatchSnapshot();
    expect(await readFile(result.backup, 'utf8')).toBe(existing);
    await d.run('tokens', 'list', '--json');
    const tokens = d.io.json<Array<{ tool: string; revoked: boolean }>>();
    expect(tokens).toEqual([expect.objectContaining({ tool, profile: 'coding', revoked: false })]);
  });

  it('a new config file is created, and a second setup replaces the entry and the token', async () => {
    const d = world.device({ interactive: false });
    expect(await d.run('setup', 'continue', '--profile', 'coding')).toBe(ExitCode.ok);
    const first = await read(d, '.continue/config.yaml');
    expect(stable(first, d.home)).toMatchSnapshot();
    expect(await d.run('setup', 'continue', '--profile', 'coding')).toBe(ExitCode.ok);
    const second = await read(d, '.continue/config.yaml');
    expect(second.match(/name: Codefree coding/g)).toHaveLength(1);
    expect(second).not.toBe(first); // a fresh token
    await d.run('tokens', 'list', '--json');
    expect(
      d.io
        .json<Array<{ revoked: boolean }>>()
        .map((t) => t.revoked)
        .sort(),
    ).toEqual([false, true]);
    const backups = (await readdir(join(d.home, '.continue'))).filter((f) => f.includes('codefree-backup'));
    expect(backups).toHaveLength(1);
  });

  it('--dry-run shows the diff and writes nothing', async () => {
    const d = world.device({ interactive: false });
    const path = await seed(d, '.aider.conf.yml', '# aider settings\nmodel: gpt-4o\n');
    expect(await d.run('setup', 'aider', '--profile', 'coding', '--dry-run')).toBe(ExitCode.ok);
    expect(stable(d.io.stdout.at(-1) ?? '', d.home)).toMatchSnapshot();
    expect(await readFile(path, 'utf8')).toBe('# aider settings\nmodel: gpt-4o\n');
    await d.run('tokens', 'list', '--json');
    expect(d.io.json()).toEqual([]);
  });

  it('cline and generic print what to paste', async () => {
    const d = world.device({ interactive: false });
    expect(await d.run('setup', 'cline', '--profile', 'coding', '--json')).toBe(ExitCode.ok);
    expect(stable(JSON.stringify(d.io.json()), d.home)).toMatchSnapshot();
    expect(await d.run('setup', 'generic', '--profile', 'coding')).toBe(ExitCode.ok);
    expect(stable(d.io.stdout.at(-1) ?? '', d.home)).toMatchSnapshot();
    expect(await d.run('setup', 'nope')).toBe(ExitCode.usage);
  });

  it.each([
    ['claude-code', '.claude/settings.json', '{"env":{"FOO":"bar"}}\n'],
    ['codex', '.codex/config.toml', 'model = "o3"\n'],
    ['continue', '.continue/config.yaml', 'name: Mine\n'],
    ['aider', '.aider.conf.yml', 'model: gpt-4o\n'],
  ])(
    '%s: --undo puts the backup back, or removes a file setup created, and revokes the token',
    async (tool, relative, existing) => {
      const d = world.device({ interactive: false });
      // Undo with nothing set up is refused.
      expect(await d.run('setup', tool, '--undo')).toBe(ExitCode.usage);
      // A config that was there: the backup goes back, and the backup file is gone.
      const path = await seed(d, relative, existing);
      expect(await d.run('setup', tool, '--profile', 'coding', '--json')).toBe(ExitCode.ok);
      const { backup } = d.io.json<{ backup: string }>();
      expect(await read(d, relative)).not.toBe(existing);
      expect(await d.run('setup', tool, '--undo', '--json')).toBe(ExitCode.ok);
      expect(d.io.json()).toEqual({ tool, restored: path });
      expect(await read(d, relative)).toBe(existing);
      await expect(readFile(backup, 'utf8')).rejects.toThrow();
      await d.run('tokens', 'list', '--json');
      expect(d.io.json<Array<{ revoked: boolean }>>().every((x) => x.revoked)).toBe(true);
      // A config setup created: undo removes it.
      const e = world.device({ interactive: false });
      expect(await e.run('setup', tool, '--profile', 'coding')).toBe(ExitCode.ok);
      expect(await e.run('setup', tool, '--undo', '--json')).toBe(ExitCode.ok);
      expect(e.io.json()).toEqual({ tool, removed: join(e.home, relative) });
      await expect(read(e, relative)).rejects.toThrow();
    },
  );

  it('--status shows each tool installed and connected, and undo for a tool to paste revokes its key', async () => {
    const d = world.device({ interactive: false });
    await mkdir(join(d.home, '.codex'), { recursive: true });
    await mkdir(join(d.home, '.cursor'), { recursive: true });
    expect(await d.run('setup', 'cursor', '--profile', 'coding')).toBe(ExitCode.ok);
    expect(await d.run('setup', '--status', '--json')).toBe(ExitCode.ok);
    const status = d.io.json<Array<{ id: string; installed: boolean | null; connected: boolean }>>();
    expect(status.length).toBeGreaterThanOrEqual(22);
    const of = (id: string) => status.find((s) => s.id === id);
    expect(of('codex')).toMatchObject({ installed: true, connected: false });
    expect(of('aider')).toMatchObject({ installed: true }); // its config sits in the home folder itself
    expect(of('cursor')).toMatchObject({ installed: true, connected: true });
    expect(of('goose')).toMatchObject({ installed: false, connected: false });
    expect(of('roo-code')).toMatchObject({ installed: null });
    expect(await d.run('setup', 'cursor', '--undo')).toBe(ExitCode.ok);
    expect(d.io.stdout.at(-1)).toContain("Cursor's Codefree key no longer works.");
    await d.run('tokens', 'list', '--json');
    expect(d.io.json()).toEqual([expect.objectContaining({ tool: 'cursor', revoked: true })]);
    expect(await d.run('setup', '--status', '--json')).toBe(ExitCode.ok);
    expect(
      d.io.json<Array<{ id: string; connected: boolean }>>().find((s) => s.id === 'cursor')?.connected,
    ).toBe(false);
  });

  it('adds model aliases for Claude Code to the settings', async () => {
    const webToken = await world.seedAccount('u-setup', 'setup@example.com');
    const d = world.device({ webToken, interactive: false });
    expect(await d.run('login')).toBe(ExitCode.ok);
    d.io.stdin = GROQ_KEY;
    expect(await d.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    expect(await d.run('profiles', 'add', 'coding', '--model', 'qwen-coder')).toBe(ExitCode.ok);
    expect(await d.run('setup', 'claude-code', '--json')).toBe(ExitCode.ok);
    const settings = JSON.parse(await read(d, '.claude/settings.json')) as { env: Record<string, string> };
    expect(settings.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:4141',
      ANTHROPIC_MODEL: 'codefree/coding',
    });
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toMatch(/^cfk_/);
    // The token works with the CLI's own gateway, and the aliases route Claude model names to the profile.
    const { createLocalGateway } = await import('../src/index.js');
    const gateway = await createLocalGateway(d.services);
    const res = await gateway.handler(
      new Request('http://127.0.0.1:4141/v1/messages', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4141',
          'x-api-key': settings.env.ANTHROPIC_AUTH_TOKEN as string,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-5',
          max_tokens: 20,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('x-codefree-route')).toBe('groq/qwen-coder');
  });
});

describe('codefree launch', () => {
  const running = async () => Response.json({ status: 'ok' });

  it('runs the tool with a 12-hour token in its environment, and writes nothing', async () => {
    const d = world.device({ interactive: false, gateway: running });
    expect(await d.run('launch', 'claude-code', '--profile', 'coding', '--', '--resume')).toBe(0);
    const [call] = d.launched;
    expect(call?.command).toBe('claude');
    expect(call?.args).toEqual(['--resume']);
    expect(call?.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:4141',
      ANTHROPIC_MODEL: 'codefree/coding',
    });
    expect(call?.env.ANTHROPIC_AUTH_TOKEN).toMatch(/^cfk_/);
    await expect(readdir(join(d.home, '.claude'))).rejects.toThrow();
    const { clientSchema } = await import('@codefree/db/client');
    const [token] = await d.db.select().from(clientSchema.localToken);
    expect((token?.expiresAt ?? 0) - d.services.clock.now()).toBe(12 * 60 * 60 * 1000);
  });

  it('passes Codex its provider as config overrides', async () => {
    const d = world.device({ interactive: false, gateway: running });
    expect(await d.run('launch', 'codex', '--profile', 'coding')).toBe(0);
    expect(d.launched[0]?.args).toEqual([
      '-c',
      'model_provider="codefree"',
      '-c',
      'model_providers.codefree.name="Codefree"',
      '-c',
      'model_providers.codefree.base_url="http://127.0.0.1:4141/v1"',
      '-c',
      'model_providers.codefree.wire_api="responses"',
      '-c',
      'model_providers.codefree.env_key="CODEFREE_TOKEN"',
      '--model',
      'codefree/coding',
    ]);
    expect(d.launched[0]?.env.CODEFREE_TOKEN).toMatch(/^cfk_/);
  });

  it('needs a running gateway, and a tool that runs outside an editor', async () => {
    const down = world.device({ interactive: false });
    expect(await down.run('launch', 'aider', '--json')).toBe(ExitCode.error);
    expect(down.io.json()).toMatchObject({ error: { code: 'not_running' } });
    const up = world.device({ interactive: false, gateway: running });
    expect(await up.run('launch', 'cline')).toBe(ExitCode.usage);
  });
});

describe('gateway autostart', () => {
  it.each(['darwin', 'linux', 'win32'])('%s: the login item it would create', (platform) => {
    expect(autostartPlan(platform, '/home/ada', ['/opt/codefree/bin/codefree'], 4141)).toMatchSnapshot();
  });

  it('writes the unit and enables it, and --off undoes both', async () => {
    const d = world.device({ interactive: false, platform: 'linux' });
    expect(await d.run('gateway', 'autostart')).toBe(ExitCode.ok);
    const unit = await read(d, '.config/systemd/user/codefree-gateway.service');
    expect(unit).toContain('ExecStart=/opt/codefree/bin/codefree gateway start --port 4141');
    expect(d.executed).toEqual([
      ['systemctl', ['--user', 'daemon-reload']],
      ['systemctl', ['--user', 'enable', '--now', 'codefree-gateway.service']],
    ]);
    expect(await d.run('gateway', 'autostart', '--off')).toBe(ExitCode.ok);
    await expect(read(d, '.config/systemd/user/codefree-gateway.service')).rejects.toThrow();
    expect(d.executed.at(-1)).toEqual([
      'systemctl',
      ['--user', 'disable', '--now', 'codefree-gateway.service'],
    ]);
  });

  it('setup offers autostart in a terminal, and --autostart turns it on without asking', async () => {
    const asked = world.device({ answers: ['n'], platform: 'linux' });
    expect(await asked.run('setup', 'aider', '--profile', 'coding')).toBe(ExitCode.ok);
    expect(asked.executed).toEqual([]);
    const flagged = world.device({ interactive: false, platform: 'linux' });
    expect(await flagged.run('setup', 'aider', '--profile', 'coding', '--autostart')).toBe(ExitCode.ok);
    expect(flagged.executed.at(-1)?.[0]).toBe('systemctl');
  });
});
