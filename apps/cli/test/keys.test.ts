// SPDX-License-Identifier: Apache-2.0
// `codefree keys` (ADR-046, ADR-050): import, several keys per provider, list, test, monthly caps, and an export
// written only where the user names, after a warning.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseKeyFile } from '../src/commands/keys.js';
import { ExitCode } from '../src/index.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
const dir = mkdtempSync(join(tmpdir(), 'codefree-keys-'));
afterAll(() => {
  world.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('parseKeyFile', () => {
  it('reads env lines, a {provider: key} object, a list, and an export', () => {
    expect(parseKeyFile(`# keys\nexport GROQ_API_KEY="gsk_1"\nGEMINI_API_KEY=g2\nNOT_A_KEY=x\n`)).toEqual([
      { provider: 'groq', key: 'gsk_1' },
      { provider: 'google-gemini', key: 'g2' },
    ]);
    expect(parseKeyFile('{"groq": "gsk_2"}')).toEqual([{ provider: 'groq', key: 'gsk_2' }]);
    expect(
      parseKeyFile('{"format": "codefree-keys", "keys": [{"provider": "groq", "label": "G", "key": "k"}]}'),
    ).toEqual([{ provider: 'groq', key: 'k', label: 'G' }]);
  });
});

describe('codefree keys', () => {
  it('imports keys, holds two for one provider, lists and tests them, and caps one a month', async () => {
    const d = world.device({ interactive: false });
    const envFile = join(dir, 'keys.env');
    writeFileSync(envFile, `GROQ_API_KEY=${GROQ_KEY}\n`);
    expect(await d.run('keys', 'import', envFile, '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual({ imported: ['groq'] });
    d.io.stdin = `${GROQ_KEY}\n`;
    expect(await d.run('keys', 'add', 'groq', '--key-stdin', '--label', 'Groq 2', '--json')).toBe(
      ExitCode.ok,
    );

    expect(await d.run('keys', 'list', '--json')).toBe(ExitCode.ok);
    const list = d.io.json<Array<{ connection: string; label: string; key: string | null }>>();
    expect(list.map((k) => k.label)).toEqual(['Groq', 'Groq 2']);
    expect(list.every((k) => k.key === '…mnop')).toBe(true);

    expect(await d.run('keys', 'test', '--json')).toBe(ExitCode.ok);
    expect(d.io.json()).toEqual([
      expect.objectContaining({ label: 'Groq', ok: true }),
      expect.objectContaining({ label: 'Groq 2', ok: true }),
    ]);

    // A monthly cap of one request on each key: two chats use both, the third finds none left.
    const [first, second] = list;
    expect(await d.run('keys', 'cap', first?.connection ?? '', '--requests', '1', '--json')).toBe(
      ExitCode.ok,
    );
    expect(await d.run('keys', 'cap', second?.connection ?? '', '--requests', '1', '--json')).toBe(
      ExitCode.ok,
    );
    expect(d.io.json()).toMatchObject({ caps: { requests_per_month: 1 } });
    expect(await d.run('chat', 'one', '--model', 'groq/qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'two', '--model', 'groq/qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'three', '--model', 'groq/qwen-coder', '--json')).not.toBe(ExitCode.ok);
    expect(await d.run('keys', 'cap', 'Groq 2', '--off', '--json')).toBe(ExitCode.ok);
    expect(await d.run('chat', 'four', '--model', 'groq/qwen-coder', '--json')).toBe(ExitCode.ok);
  });

  it('exports only after a warning, and only to the file named', async () => {
    const d = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
    expect(await d.run('keys', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
    const out = mkdtempSync(join(dir, 'export-'));
    const file = join(out, 'my-keys.json');
    expect(await d.run('keys', 'export', file, '--json')).toBe(ExitCode.usage);
    expect(readdirSync(out)).toEqual([]);
    expect(await d.run('keys', 'export', file, '--yes', '--json')).toBe(ExitCode.ok);
    expect(readdirSync(out)).toEqual(['my-keys.json']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      format: 'codefree-keys',
      keys: [{ provider: 'groq', label: 'Groq', key: GROQ_KEY }],
    });
  });
});
