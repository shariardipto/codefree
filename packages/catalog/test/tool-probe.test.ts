// SPDX-License-Identifier: Apache-2.0
// The weekly tool-calling probe (ADR-028) against fixture models: a structured call is verified, a call written as
// text is recovered, anything else is broken, and a provider that refuses the request records nothing. The catalog
// build keeps each model's last result until a new one replaces it.
import type { ProviderEndpoint } from '@codefree/adapters';
import { describe, expect, it } from 'vitest';
import { buildCatalog, PROBE_TOOL, type ProviderManifest, probeToolCalling } from '../src/index.js';

const endpoint: ProviderEndpoint = {
  protocol: 'openai-chat',
  baseUrl: 'https://api.zeta.test/v1',
  auth: { type: 'bearer' },
};
const today = '2026-12-01';

const message = (body: object) =>
  Response.json({
    id: 'c1',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', ...body }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });

/** Fixture models, each answering the probe its own way. */
const sent: Array<Record<string, unknown>> = [];
const zeta = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const body = (await request.json()) as { model: string; tools?: unknown };
  sent.push(body);
  switch (body.model) {
    case 'zeta-tools':
      return message({
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
          },
        ],
      });
    case 'zeta-text':
      return message({
        content: '<tool_call>{"name": "get_weather", "arguments": {"city": "Paris, France"}}</tool_call>',
      });
    case 'zeta-chatty':
      return message({ content: 'It is probably mild in Paris today.' });
    case 'zeta-wrong':
      return message({
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Lyon"}' } },
        ],
      });
    default:
      return Response.json({ error: { message: 'Rate limit reached. Try again in 30s.' } }, { status: 429 });
  }
}) as typeof fetch;

describe('the tool-calling probe', () => {
  it('asks with one declared tool', async () => {
    sent.length = 0;
    await probeToolCalling(endpoint, 'zeta-tools', { apiKey: 'k', fetch: zeta, today });
    expect(sent[0]).toMatchObject({
      model: 'zeta-tools',
      tools: [{ type: 'function', function: { name: PROBE_TOOL.name, parameters: PROBE_TOOL.parameters } }],
    });
  });

  it('marks a structured call verified, a call written as text recovered, and anything else broken', async () => {
    const run = (model: string) => probeToolCalling(endpoint, model, { apiKey: 'k', fetch: zeta, today });
    expect(await run('zeta-tools')).toEqual({
      result: { status: 'verified', checked: today },
      detail: 'structured call',
    });
    expect(await run('zeta-text')).toEqual({
      result: { status: 'recovered', checked: today },
      detail: 'call written as text',
    });
    expect(await run('zeta-chatty')).toEqual({
      result: { status: 'broken', checked: today },
      detail: 'no tool call',
    });
    expect((await run('zeta-wrong')).result?.status).toBe('broken');
    // A rate limit says nothing about the model: no result, so last week's stands.
    expect(await run('zeta-limited')).toEqual({ detail: 'skipped: rate_limited' });
  });
});

describe('probe results in the catalog', () => {
  const manifest: ProviderManifest = {
    id: 'zeta',
    name: 'Zeta',
    protocol: 'openai-chat',
    base_url: 'https://api.zeta.test/v1',
    auth: { type: 'bearer' },
    discovery: { type: 'openai-models' },
    models_source: 'models.dev',
    status: 'unverified',
  };
  const modelsDev = {
    zeta: {
      models: {
        'zeta-tools': { tool_call: true, limit: { context: 128000, output: 8192 } },
        'zeta-text': { tool_call: true, limit: { context: 128000, output: 8192 } },
      },
    },
  };

  it('records each model’s result, and keeps it until the next probe replaces it', () => {
    const first = buildCatalog({
      manifests: [manifest],
      modelsDev,
      toolProbes: {
        zeta: {
          'zeta-tools': { status: 'broken', checked: '2026-11-24' },
          'zeta-text': { status: 'recovered', checked: '2026-11-24' },
        },
      },
      generatedAt: '2026-11-24T03:00:00.000Z',
    });
    const statuses = (catalog: typeof first) =>
      Object.fromEntries(catalog.providers[0]?.models.map((m) => [m.id, m.tool_calling]) ?? []);
    expect(statuses(first)).toEqual({
      'zeta-text': { status: 'recovered', checked: '2026-11-24' },
      'zeta-tools': { status: 'broken', checked: '2026-11-24' },
    });
    // The nightly build in between: no new results, so the last ones stand.
    const nightly = buildCatalog({
      manifests: [manifest],
      modelsDev,
      previous: first,
      generatedAt: '2026-11-25T03:00:00.000Z',
    });
    expect(statuses(nightly)).toEqual(statuses(first));
    // A week on, a new result replaces the old one; the other model keeps its own.
    const next = buildCatalog({
      manifests: [manifest],
      modelsDev,
      previous: nightly,
      toolProbes: { zeta: { 'zeta-tools': { status: 'verified', checked: '2026-12-01' } } },
      generatedAt: '2026-12-01T03:00:00.000Z',
    });
    expect(statuses(next)).toEqual({
      'zeta-text': { status: 'recovered', checked: '2026-11-24' },
      'zeta-tools': { status: 'verified', checked: '2026-12-01' },
    });
  });
});
