// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { recoverToolCalls, splitStreamText } from '../src/index.js';

let n = 0;
const options = { tools: ['get_weather', 'search'], newId: () => `call_${++n}` };
const recover = (text: string) => {
  n = 0;
  return recoverToolCalls(text, options);
};
const weather = { id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' };

describe('recoverToolCalls', () => {
  it.each([
    ['tool_call tags', '<tool_call>\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n</tool_call>'],
    ['tool_use tags', '<tool_use>{"name":"get_weather","input":{"city":"Paris"}}</tool_use>'],
    ['an unclosed tag at the end', '<tool_call>{"name":"get_weather","arguments":{"city":"Paris"}}'],
    ['function= tags', '<function=get_weather>{"city": "Paris"}</function>'],
    ['a [TOOL_CALLS] array', '[TOOL_CALLS] [{"name": "get_weather", "arguments": {"city": "Paris"}}]'],
    ['[TOOL_CALLS] name[ARGS]', '[TOOL_CALLS]get_weather[ARGS]{"city": "Paris"}'],
    ['a python_tag', '<|python_tag|>{"name": "get_weather", "parameters": {"city": "Paris"}}'],
    ['a json fence', '```json\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'],
    ['a bare object', '  {"name": "get_weather", "arguments": "{\\"city\\": \\"Paris\\"}"}  '],
    [
      'the OpenAI shape',
      '{"type":"function","function":{"name":"functions.get_weather","arguments":"{\\"city\\":\\"Paris\\"}"}}',
    ],
  ])('recovers %s', (_name, text) => {
    expect(recover(text)).toEqual({ text: '', calls: [weather] });
  });

  it('keeps the text around the call, and takes several calls in order', () => {
    const out = recover(
      'Let me check.\n<tool_call>{"name":"get_weather","arguments":{"city":"Paris"}}</tool_call>\n' +
        '<tool_call>{"name":"search","arguments":{"q":"news"}}</tool_call>',
    );
    expect(out).toEqual({
      text: 'Let me check.',
      calls: [weather, { id: 'call_2', name: 'search', arguments: '{"q":"news"}' }],
    });
  });

  it('treats the object after a named marker as the arguments, even with a "name" field', () => {
    const out = recoverToolCalls('<function=search>{"name": "Ada", "q": "x"}</function>', options);
    expect(out?.calls[0]).toMatchObject({ name: 'search', arguments: '{"name":"Ada","q":"x"}' });
  });

  it('defaults missing arguments to an empty object', () => {
    expect(recover('<tool_call>{"name":"search"}</tool_call>')?.calls[0]?.arguments).toBe('{}');
  });

  it('leaves text alone unless every call names a declared tool with object arguments', () => {
    for (const text of [
      '<tool_call>{"name":"delete_everything","arguments":{}}</tool_call>',
      '<tool_call>{"name":"get_weather","arguments":"Paris"}</tool_call>',
      '<tool_call>{"name":"get_weather","arguments":[1]}</tool_call>',
      '<tool_call>{"name":"get_weather","arguments":{"city":"Paris"}}{"name":"rm","arguments":{}}</tool_call>',
      '<tool_call>{not json}</tool_call>',
      '```json\n{"temperature": 21}\n```',
      '{"name": "get_weather"',
      'The weather in Paris is mild.',
      '',
    ]) {
      expect(recover(text)).toBeUndefined();
    }
    expect(recoverToolCalls('<tool_call>{"name":"search"}</tool_call>', { tools: [] })).toBeUndefined();
  });

  it('gives each call a fresh id by default', () => {
    const out = recoverToolCalls(
      '<tool_call>{"name":"search"}</tool_call><tool_call>{"name":"search"}</tool_call>',
      {
        tools: ['search'],
      },
    );
    const ids = out?.calls.map((c) => c.id) ?? [];
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toMatch(/^call_[0-9a-f]{24}$/);
  });
});

describe('splitStreamText', () => {
  it('passes plain text straight through', () => {
    expect(splitStreamText('Hello there, how are you?', true)).toEqual({
      safe: 'Hello there, how are you?',
      held: '',
    });
  });

  it('holds from a marker, and from a marker cut off at the end', () => {
    expect(splitStreamText('Checking. <tool_call>{"na', false)).toEqual({
      safe: 'Checking. ',
      held: '<tool_call>{"na',
    });
    expect(splitStreamText('Checking. <tool_c', false)).toEqual({ safe: 'Checking. ', held: '<tool_c' });
    expect(splitStreamText('Done [TOOL', false)).toEqual({ safe: 'Done ', held: '[TOOL' });
  });

  it('holds JSON only at the start of a message', () => {
    expect(splitStreamText('  {"name": "get_', true)).toEqual({ safe: '  ', held: '{"name": "get_' });
    expect(splitStreamText('the set {1, 2}', false).held).toBe('');
  });

  it('holds tool-language fences and unfinished fence lines, but not ordinary code blocks', () => {
    expect(splitStreamText('Here:\n```json\n{"name"', false)).toEqual({
      safe: 'Here:\n',
      held: '```json\n{"name"',
    });
    expect(splitStreamText('Here:\n```py', false)).toEqual({ safe: 'Here:\n', held: '```py' });
    const code = 'Example:\n```python\nprint(1)\n```\nDone.';
    expect(splitStreamText(code, false)).toEqual({ safe: code, held: '' });
    expect(splitStreamText('Use `x` here `', false)).toEqual({ safe: 'Use `x` here ', held: '`' });
  });
});
