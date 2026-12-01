// SPDX-License-Identifier: Apache-2.0
// Auto and Manual (ADR-048): the mode and Manual's order are set on one machine, sync to another, and route there.
import { afterAll, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/index.js';
import { createWorld, GROQ_KEY } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

describe('models mode, enable, disable and order', () => {
  it('sets Manual on one machine, and the other routes in that order; Auto uses every free model again', async () => {
    const webToken = await world.seedAccount('u-modes', 'modes@example.com');
    const a = world.device({ webToken, interactive: false, stdin: `${GROQ_KEY}\n` });
    const b = world.device({ webToken, interactive: false });
    expect(await a.run('login', '--json')).toBe(ExitCode.ok);
    expect(await b.run('login', '--json')).toBe(ExitCode.ok);
    expect(
      await a.run(
        'providers',
        'add',
        'groq',
        '--key-stdin',
        '--model',
        'qwen-coder',
        '--model',
        'llama-3.3-70b',
      ),
    ).toBe(ExitCode.ok);

    // Auto, the default: tools set up for codefree/coding get every free model.
    expect(await a.run('chat', 'hi', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);

    expect(await a.run('models', 'mode', 'manual', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({
      mode: 'manual',
      manual: [{ model: 'qwen-coder' }, { model: 'llama-3.3-70b' }],
    });
    expect(await a.run('models', 'order', 'groq/llama-3.3-70b', '--json')).toBe(ExitCode.ok);
    expect(await a.run('models', 'disable', 'qwen-coder', '--json')).toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({
      mode: 'manual',
      manual: [
        { model: 'llama-3.3-70b', on: true },
        { model: 'qwen-coder', on: false },
      ],
    });
    expect(await a.run('models', 'enable', 'nothing-like-this')).toBe(ExitCode.usage);

    // The other machine reads the settings, and routes in Manual's order.
    expect(await b.run('sync', '--json')).toBe(ExitCode.ok);
    expect(await b.run('chat', 'hello', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ route: 'groq/llama-3.3-70b' });

    // Everything off: Manual says so.
    expect(await a.run('models', 'disable', 'llama-3.3-70b')).toBe(ExitCode.ok);
    expect(await a.run('chat', 'x', '--model', 'codefree/coding', '--json')).not.toBe(ExitCode.ok);
    expect(a.io.json()).toMatchObject({
      error: { message: expect.stringContaining('Manual mode has no free model') },
    });

    // Back to Auto.
    expect(await b.run('models', 'mode', 'auto', '--json')).toBe(ExitCode.ok);
    expect(b.io.json()).toMatchObject({ mode: 'auto' });
    expect(await a.run('sync')).toBe(ExitCode.ok);
    expect(await a.run('chat', 'again', '--model', 'codefree/coding', '--json')).toBe(ExitCode.ok);
  });
});
