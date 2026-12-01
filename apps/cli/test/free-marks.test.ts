// SPDX-License-Identifier: Apache-2.0
// Free-list marks a provider's answers leave (ADR-045, ADR-046; free-marks.ts).
import { afterAll, describe, expect, it } from 'vitest';
import { aboveFreePlan, pendingMarks } from '../src/free-marks.js';
import { createLocalGateway } from '../src/gateway-runtime.js';
import { ExitCode } from '../src/index.js';
import { cachedSettings } from '../src/settings-sync.js';
import { createWorld, GROQ_KEY, signedCatalog } from './harness.js';

const world = createWorld();
afterAll(() => world.close());

describe('aboveFreePlan', () => {
  it('names the first reported limit above the free plan, and nothing at or under it', () => {
    const headers = { rpd: 'x-ratelimit-limit-requests', tpm: 'x-ratelimit-limit-tokens' };
    const plan = { rpd: 1000, tpm: 8000 };
    expect(
      aboveFreePlan(new Headers({ 'x-ratelimit-limit-requests': '1000' }), headers, plan),
    ).toBeUndefined();
    expect(aboveFreePlan(new Headers({ 'x-ratelimit-limit-tokens': '250000' }), headers, plan)).toBe(
      "x-ratelimit-limit-tokens is 250000, above the free plan's 8000",
    );
    expect(aboveFreePlan(new Headers(), headers, plan)).toBeUndefined();
  });
});

describe('marks from provider answers', () => {
  it('hides a model the provider says needs a paid plan, warns on a key with paid-plan limits, and saves both with the next write', async () => {
    Object.assign(
      world.catalog,
      await signedCatalog(
        131_072,
        undefined,
        {},
        {
          groqRule: { limit_headers: { tpm: 'x-ratelimit-limit-tokens' }, limits: { tpm: 8000 } },
        },
      ),
    );
    world.groqAnswers.set('qwen-coder', (usual) =>
      Response.json(usual, { headers: { 'x-ratelimit-limit-tokens': '250000' } }),
    );
    try {
      const d = world.device({ interactive: false, stdin: `${GROQ_KEY}\n` });
      expect(await d.run('providers', 'add', 'groq', '--key-stdin')).toBe(ExitCode.ok);
      expect(await d.run('setup', 'generic', '--json')).toBe(ExitCode.ok);
      const { base_url, token } = d.io.json<{ base_url: string; token: string }>();
      const gateway = await createLocalGateway(d.services);
      const ask = async (model: string) =>
        (
          await gateway.handler(
            new Request(`${base_url}/chat/completions`, {
              method: 'POST',
              headers: {
                host: new URL(base_url).host,
                authorization: `Bearer ${token}`,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }] }),
            }),
          )
        ).status;

      expect(await ask('groq/qwen-coder')).toBe(200); // it works, with a warning on the key
      world.groqAnswers.set('qwen-coder', () =>
        Response.json({ error: { message: 'This model requires a paid plan.' } }, { status: 402 }),
      );
      expect(await ask('groq/qwen-coder')).not.toBe(200);
      expect(await ask('groq/qwen-coder')).toBe(403); // hidden now: refused as a paid model
      const marks = await pendingMarks(await d.services.db());
      expect(marks.map((m) => m.op).sort()).toEqual(['mark_paid_model', 'mark_paid_plan']);

      // The next settings write carries them, and the device keeps none waiting.
      expect(await d.run('profiles', 'add', 'marks', '--mode', 'auto')).toBe(ExitCode.ok);
      expect(await pendingMarks(await d.services.db())).toEqual([]);
      const [conn] = (await cachedSettings(await d.services.db())).settings.connections;
      expect(conn?.paid_models).toEqual(['qwen-coder']);
      expect(conn?.paid_plan?.detail).toContain('250000');
      await gateway.close?.();
    } finally {
      world.groqAnswers.clear();
      Object.assign(world.catalog, await signedCatalog());
    }
  });
});
