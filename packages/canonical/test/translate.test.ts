// SPDX-License-Identifier: Apache-2.0
// Gate A check 2: every Chat/Responses/Messages pair translates without losing what the target can carry.
import { describe, expect, it } from 'vitest';
import {
  anthropicMessages,
  FORMAT_IDS,
  FORMATS,
  openaiChat,
  openaiResponses,
  TranslationError,
} from '../src/index.js';
import type { CanonicalRequest } from '../src/types.js';
import {
  collectStream,
  normalizeFor,
  parseStreamText,
  REQUESTS,
  RESPONSES,
  renderStreamText,
  STREAMS,
  stripOrigins,
} from './helpers.js';

const strip = (req: CanonicalRequest) => ({ ...req, extra: undefined });

describe('requests: round trip per format', () => {
  for (const f of FORMAT_IDS) {
    it(`${f}: parse(build(parse(x))) == parse(x)`, () => {
      const once = FORMATS[f].parseRequest(REQUESTS[f]);
      expect(strip(FORMATS[f].parseRequest(FORMATS[f].buildRequest(once)))).toEqual(strip(once));
    });
  }
});

describe('requests: every format pair carries the same conversation', () => {
  for (const from of FORMAT_IDS) {
    for (const to of FORMAT_IDS) {
      it(`${from} -> ${to}`, () => {
        const canonical = FORMATS[from].parseRequest(REQUESTS[from]);
        const back = FORMATS[to].parseRequest(FORMATS[to].buildRequest(canonical));
        expect(back.system.map((s) => s.text)).toEqual(['You are a helpful coding assistant.']);
        expect(back.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
        const call = back.messages[1]?.content[0];
        expect(call).toMatchObject({ type: 'tool_call', name: 'get_weather' });
        expect(JSON.parse(call?.type === 'tool_call' ? call.arguments : '')).toEqual({ city: 'Paris' });
        const result = back.messages[2]?.content[0];
        expect(result).toMatchObject({
          type: 'tool_result',
          content: [{ type: 'text', text: 'Sunny, 21°C' }],
        });
        expect(result?.type === 'tool_result' && call?.type === 'tool_call' && result.toolCallId).toBe(
          call?.type === 'tool_call' ? call.id : '',
        );
        expect(back.messages[0]?.content[1]).toMatchObject({
          type: 'image',
          source: { kind: 'base64', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
        });
        expect(back.tools?.[0]).toMatchObject({ name: 'get_weather', parameters: { required: ['city'] } });
        expect(back).toMatchObject({ temperature: 0.2, maxOutputTokens: 512 });
      });
    }
  }
});

describe('responses: every format pair', () => {
  for (const from of FORMAT_IDS) {
    for (const to of FORMAT_IDS) {
      it(`${from} -> ${to}`, () => {
        const canonical = FORMATS[from].parseResponse(RESPONSES[from]);
        const back = FORMATS[to].parseResponse(FORMATS[to].buildResponse(canonical));
        expect(stripOrigins(back)).toEqual(stripOrigins(normalizeFor(canonical, to)));
      });
    }
  }
});

describe('streams', () => {
  for (const f of FORMAT_IDS) {
    it(`${f}: collected stream equals the non-stream response`, () => {
      const fromStream = collectStream(parseStreamText(f, STREAMS[f]));
      expect(stripOrigins(fromStream)).toEqual(stripOrigins(FORMATS[f].parseResponse(RESPONSES[f])));
    });
  }
  for (const from of FORMAT_IDS) {
    for (const to of FORMAT_IDS) {
      it(`${from} -> ${to}: re-rendered stream parses back to the same response`, () => {
        const canonical = collectStream(parseStreamText(from, STREAMS[from]));
        const rendered = renderStreamText(to, parseStreamText(from, STREAMS[from]));
        const back = collectStream(parseStreamText(to, rendered));
        expect(stripOrigins(back)).toEqual(stripOrigins(normalizeFor(canonical, to)));
      });
    }
  }
});

describe('explicit mappings', () => {
  it('Chat tool flow becomes Anthropic tool_use / tool_result in the right roles', () => {
    const out = anthropicMessages.buildRequest(openaiChat.parseRequest(REQUESTS['openai-chat']));
    expect(out.system).toBe('You are a helpful coding assistant.');
    expect(out.stop_sequences).toEqual(['END']);
    expect(out.tool_choice).toEqual({ type: 'auto' });
    expect(out.messages).toEqual([
      expect.objectContaining({ role: 'user' }),
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'Paris' } }],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: 'Sunny, 21°C' },
          { type: 'text', text: 'Thanks! Summarize in one line.' },
        ],
      },
    ]);
  });

  it('Anthropic cache usage maps to OpenAI totals and back', () => {
    const res = anthropicMessages.parseResponse(RESPONSES['anthropic-messages']);
    expect(res.usage).toEqual({
      inputTokens: 125,
      outputTokens: 42,
      cachedInputTokens: 20,
      cacheCreationInputTokens: 5,
    });
    expect(openaiChat.buildResponse(res).usage).toEqual({
      prompt_tokens: 125,
      completion_tokens: 42,
      total_tokens: 167,
      prompt_tokens_details: { cached_tokens: 20 },
    });
    expect(anthropicMessages.buildResponse(res).usage).toEqual({
      input_tokens: 100,
      output_tokens: 42,
      cache_read_input_tokens: 20,
      cache_creation_input_tokens: 5,
    });
  });

  it('maps stop reasons', () => {
    const base = openaiChat.parseResponse(RESPONSES['openai-chat']);
    const finish = (stopReason: typeof base.stopReason) => {
      const choices = openaiChat.buildResponse({ ...base, stopReason }).choices as Array<{
        finish_reason: string;
      }>;
      return choices[0]?.finish_reason;
    };
    expect(finish('end_turn')).toBe('stop');
    expect(finish('max_tokens')).toBe('length');
    expect(finish('tool_use')).toBe('tool_calls');
    expect(anthropicMessages.buildResponse({ ...base, stopReason: 'content_filter' }).stop_reason).toBe(
      'refusal',
    );
    expect(openaiResponses.buildResponse({ ...base, stopReason: 'max_tokens' })).toMatchObject({
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
    });
  });

  it('only replays reasoning to the format that produced it', () => {
    const fromAnthropic = anthropicMessages.parseResponse(RESPONSES['anthropic-messages']);
    const asResponses = openaiResponses.buildResponse(fromAnthropic).output as Array<{ type: string }>;
    expect(asResponses.map((o) => o.type)).toEqual(['message', 'function_call']);
    const asAnthropic = anthropicMessages.buildResponse(fromAnthropic).content as Array<{
      type: string;
      signature?: string;
    }>;
    expect(asAnthropic[0]).toEqual({
      type: 'thinking',
      thinking: 'The user wants a forecast.',
      signature: 'sig-abc',
    });
  });

  it('maps Anthropic thinking budgets to OpenAI effort and back', () => {
    const req = anthropicMessages.parseRequest({
      ...(REQUESTS['anthropic-messages'] as object),
      thinking: { type: 'enabled', budget_tokens: 4000 },
    });
    expect(openaiChat.buildRequest(req).reasoning_effort).toBe('medium');
    const fromChat = openaiChat.parseRequest({
      ...(REQUESTS['openai-chat'] as object),
      reasoning_effort: 'high',
    });
    expect(anthropicMessages.buildRequest(fromChat)).toMatchObject({
      thinking: { type: 'enabled', budget_tokens: 24576 },
      max_tokens: 24576 + 4096,
    });
  });

  it('keeps unknown fields for same-format pass-through only', () => {
    const req = openaiChat.parseRequest({ ...(REQUESTS['openai-chat'] as object), logit_bias: { '42': 1 } });
    expect(openaiChat.buildRequest(req).logit_bias).toEqual({ '42': 1 });
    expect(anthropicMessages.buildRequest(req)).not.toHaveProperty('logit_bias');
  });

  it('Responses output defaults to store=false and strict=false tools', () => {
    const out = openaiResponses.buildRequest(openaiChat.parseRequest(REQUESTS['openai-chat']));
    expect(out.store).toBe(false);
    expect((out.tools as Array<{ strict: boolean }>)[0]?.strict).toBe(false);
  });

  it('fails loudly on things a format cannot carry', () => {
    const chat = openaiChat.parseRequest(REQUESTS['openai-chat']);
    const audio = {
      ...chat,
      messages: [{ role: 'user' as const, content: [{ type: 'audio' as const, data: 'AA', format: 'wav' }] }],
    };
    expect(() => anthropicMessages.buildRequest(audio)).toThrow(TranslationError);
    const schema = { ...chat, responseFormat: { type: 'json_schema' as const, name: 'x', schema: {} } };
    expect(() => anthropicMessages.buildRequest(schema)).toThrow(/json_schema/);
    expect(() =>
      openaiChat.parseRequest({ model: 'm', messages: [], tools: [{ type: 'web_search' }] }),
    ).toThrow(TranslationError);
    expect(() => openaiChat.parseRequest({ model: 'm', messages: 'nope' })).toThrow(
      /messages must be an array/,
    );
  });

  it('keeps invalid tool-call JSON instead of losing it', () => {
    const chat = openaiChat.parseRequest(REQUESTS['openai-chat']);
    const call = chat.messages[1]?.content[0];
    if (call?.type === 'tool_call') call.arguments = '{"city": "Par';
    const back = anthropicMessages.parseRequest(anthropicMessages.buildRequest(chat));
    expect(back.messages[1]?.content[0]).toMatchObject({ arguments: '{"city": "Par' });
  });
});
