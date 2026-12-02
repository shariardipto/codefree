// SPDX-License-Identifier: Apache-2.0
// Providers, models and usage from the editor (P5-11; ADR-040): through the real CLI (from source, on Bun, with a home
// of its own), with no passphrase and no step but the key. The address is on this computer and nothing is called:
// tests never reach a provider.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiServer, signInCli, startApiServer } from '../../web/test/api-server.js';
import {
  type CliCommand,
  CliCommandError,
  connectProvider,
  describeAnswer,
  describeUsage,
  listModels,
  usageSummary,
  useModel,
} from '../src/index.js';

const home = mkdtempSync(join(tmpdir(), 'codefree-vscode-settings-'));
let api: ApiServer;
afterAll(() => {
  api?.close();
  rmSync(home, { recursive: true, force: true });
});

const cli: CliCommand = {
  command: process.platform === 'win32' ? 'npx.cmd' : 'npx',
  args: ['-y', 'bun@1.4.5', 'src/main.ts'],
  cwd: fileURLToPath(new URL('../../cli/', import.meta.url)),
  // Local mode, and a server that answers nothing: no call leaves this computer.
  env: { ...process.env, CODEFREE_HOME: home },
};

// Every client needs an account (ADR-049): the CLI signs in to a real API on this computer first.
beforeAll(async () => {
  api = await startApiServer();
  await signInCli(api, cli.env as Record<string, string>, 'vscode-settings');
}, 120_000);

describe('providers, models and usage from the editor', () => {
  it('connects a provider with a key, picks its model, and shows usage, with no passphrase', async () => {
    const added = await connectProvider(cli, 'custom', 'sk-local-key-1234', {
      baseUrl: 'http://127.0.0.1:11434/v1',
      local: true,
      model: 'llama3',
    });
    expect(added).toMatchObject({ provider: 'custom', models: 1 });

    const models = await listModels(cli);
    expect(models).toEqual([expect.objectContaining({ model: 'llama3', connection: added.id })]);
    const first = models[0];
    if (!first) throw new Error('no model');
    expect(await useModel(cli, first)).toMatchObject({ model: 'llama3', profile: 'coding' });

    const usage = await usageSummary(cli);
    expect(usage).toMatchObject({ days: 7, usage: [] });
    expect(describeUsage(usage)).toContain('Last 7 days on this computer: 0 requests, 0 tokens.');
  }, 120_000);

  it('refuses what is not a provider id or an address, and passes the CLI’s refusals on', async () => {
    await expect(connectProvider(cli, 'Not An Id', 'k')).rejects.toBeInstanceOf(CliCommandError);
    await expect(connectProvider(cli, 'custom', 'k', { baseUrl: 'javascript:alert(1)' })).rejects.toThrow(
      /Not an address/,
    );
    await expect(connectProvider(cli, 'nope-provider', 'k', { model: 'm' })).rejects.toThrow(
      /Unknown provider/,
    );
  }, 120_000);
});

describe('the playground in the editor (ADR-050)', () => {
  it('shows an answer with the model that answered, its time and its tokens', () => {
    expect(
      describeAnswer('hi', {
        model: 'codefree/coding',
        route: 'groq/qwen-coder',
        text: 'Hello!',
        latency_ms: 420,
        tokens: { input: 5, output: 2 },
      }),
    ).toBe('**You:** hi\n\nHello!\n\n_groq/qwen-coder · 420 ms · 5 in, 2 out_\n');
  });
});
