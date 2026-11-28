// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanErrorMessage,
  installConsoleRedaction,
  REDACTED,
  redactText,
  redactValue,
} from '../src/index.js';

const fill = (n: number, chars = 'aB3dE5fG7h') => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);

describe('redactText: credential formats', () => {
  it.each([
    ['Anthropic', `sk-ant-api03-${fill(40)}`, 'sk-ant-'],
    ['OpenAI project', `sk-proj-${fill(48)}`, 'sk-proj-'],
    ['OpenAI-style', `sk-${fill(40)}`, 'sk-'],
    ['OpenRouter', `sk-or-v1-${fill(64)}`, 'sk-or-v1-'],
    ['Groq', `gsk_${fill(52)}`, 'gsk_'],
    ['Google', `AIza${fill(35)}`, 'AIza'],
    ['xAI', `xai-${fill(60)}`, 'xai-'],
    ['Hugging Face', `hf_${fill(34)}`, 'hf_'],
    ['NVIDIA', `nvapi-${fill(64)}`, 'nvapi-'],
    ['Cerebras', `csk-${fill(48, 'a1b2c3')}`, 'csk-'],
    ['Fireworks', `fw_${fill(24)}`, 'fw_'],
    ['GitHub classic', `ghp_${fill(36)}`, 'ghp_'],
    ['GitHub fine-grained', `github_pat_${fill(82)}`, 'github_pat_'],
    ['AWS access key', 'AKIAIOSFODNN7EXAMPLE', 'AKIA'],
    ['Codefree token', `cfk_${fill(32)}`, 'cfk_'],
    ['JWT', `eyJ${fill(20)}.${fill(30)}.${fill(43)}`, 'eyJ'],
  ])('%s keys keep only their public marker', (_name, secret, marker) => {
    const out = redactText(`using ${secret} now`);
    expect(out).toBe(`using ${marker}${REDACTED} now`);
  });

  it('removes whole private key blocks', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\nkqhkiG9w0BAQEF\n-----END PRIVATE KEY-----';
    expect(redactText(`key: ${pem} done`)).toBe(`key: ${REDACTED} done`);
  });

  it('leaves ordinary text, model names and token counts alone', () => {
    const text =
      'Use gpt-4o or claude-sonnet-4-5 via sk-learn-style-pipelines; 1200 input_tokens, task-ask flow, AIza';
    expect(redactText(text)).toBe(text);
    expect(redactText('')).toBe('');
  });
});

describe('redactText: credential labels', () => {
  it('redacts whatever follows an Authorization header, keeping the scheme', () => {
    expect(redactText('Authorization: Bearer abc.def-123')).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redactText('proxy-authorization=Basic dXNlcjpwYXNz')).toBe(
      `proxy-authorization=Basic ${REDACTED}`,
    );
  });

  it('redacts key-like headers and fields, in any casing', () => {
    expect(redactText('x-api-key: 9f8e7d6c5b4a')).toBe(`x-api-key: ${REDACTED}`);
    expect(redactText('x-goog-api-key: plainvalue')).toBe(`x-goog-api-key: ${REDACTED}`);
    expect(redactText('{"api_key": "abc123", "model": "m"}')).toBe(
      `{"api_key": "${REDACTED}", "model": "m"}`,
    );
    expect(redactText("apiKey='abc123'")).toBe(`apiKey='${REDACTED}'`);
    expect(redactText('client_secret=s3cr3t&grant=x')).toBe(`client_secret=${REDACTED}&grant=x`);
    expect(redactText('password: hunter2')).toBe(`password: ${REDACTED}`);
  });

  it('redacts secrets in URLs: query parameters and user:password@', () => {
    expect(redactText('GET https://x.dev/v1/models?key=abc123&alt=json')).toBe(
      `GET https://x.dev/v1/models?key=${REDACTED}&alt=json`,
    );
    expect(redactText('postgres://admin:pa55word@db.internal:5432/app')).toBe(
      `postgres://admin:${REDACTED}@db.internal:5432/app`,
    );
  });
});

describe('redactValue', () => {
  it('blanks fields named like secrets (snake, camel and kebab case) and redacts text everywhere', () => {
    const input = {
      apiKey: 'plain-secret',
      'x-api-key': 'plain-secret',
      groq_api_key: 'plain-secret',
      headers: { Authorization: 'Bearer abc', accept: 'json' },
      nested: [{ refreshToken: 'r' }, `note with gsk_${fill(30)}`],
      usage: { input_tokens: 12, output_tokens: 3, max_tokens: 100 },
      flags: { secret: true, token: 42 },
    };
    expect(redactValue(input)).toEqual({
      apiKey: REDACTED,
      'x-api-key': REDACTED,
      groq_api_key: REDACTED,
      headers: { Authorization: REDACTED, accept: 'json' },
      nested: [{ refreshToken: REDACTED }, `note with gsk_${REDACTED}`],
      usage: { input_tokens: 12, output_tokens: 3, max_tokens: 100 },
      flags: { secret: true, token: 42 },
    });
    expect(input.apiKey).toBe('plain-secret'); // never mutates its input
  });

  it('marks cycles, but not values that are merely shared', () => {
    const shared = { a: 1 };
    const node: Record<string, unknown> = { left: shared, right: shared };
    node.self = node;
    expect(redactValue(node)).toEqual({ left: { a: 1 }, right: { a: 1 }, self: '[circular]' });
  });

  it('stops at a depth limit', () => {
    let deep: Record<string, unknown> = { end: true };
    for (let i = 0; i < 20; i++) deep = { next: deep };
    expect(JSON.stringify(redactValue(deep))).toContain('[nested]');
  });

  it('turns errors into plain objects with redacted text, including the cause', () => {
    const err = new Error(`bad key sk-ant-${fill(30)}`, { cause: { token: 'abc' } });
    const out = redactValue(err) as { name: string; message: string; cause: unknown };
    expect(out.name).toBe('Error');
    expect(out.message).toBe(`bad key sk-ant-${REDACTED}`);
    expect(out.cause).toEqual({ token: REDACTED });
  });
});

describe('installConsoleRedaction', () => {
  const lines: unknown[][] = [];
  const fake = {
    log: (...a: unknown[]) => void lines.push(a),
    error: (...a: unknown[]) => void lines.push(a),
  } as unknown as Console;
  let uninstall: (() => void) | undefined;
  afterEach(() => {
    uninstall?.();
    lines.length = 0;
  });

  it('redacts every argument, is idempotent, and can be undone', () => {
    const original = fake.log;
    uninstall = installConsoleRedaction(fake);
    expect(installConsoleRedaction(fake)).toBe(uninstall);
    fake.log('key', `gsk_${fill(30)}`, { password: 'x' });
    expect(lines[0]).toEqual(['key', `gsk_${REDACTED}`, { password: REDACTED }]);
    uninstall();
    expect(fake.log).toBe(original);
  });
});

describe('cleanErrorMessage', () => {
  it('redacts, collapses whitespace and caps the length', () => {
    expect(cleanErrorMessage(`  invalid key\n\n  sk-ant-${fill(30)}  `)).toBe(
      `invalid key sk-ant-${REDACTED}`,
    );
    const long = cleanErrorMessage(`upstream failed ${'y '.repeat(300)}`);
    expect(long.length).toBe(200);
    expect(long.endsWith('…')).toBe(true);
  });

  it('summarises HTML error pages by their title', () => {
    const html = '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>…</body></html>';
    expect(cleanErrorMessage(html)).toBe('HTML error page: 502 Bad Gateway');
    expect(cleanErrorMessage('<html><body>oops</body></html>')).toBe('HTML error page');
  });
});
