// SPDX-License-Identifier: Apache-2.0
// "Ask about this" and "Fix with Codefree" (doc/07-clients.md, VS Code): the prompt built from the editor's
// selection or a problem. Secret files are never sent to a model (isSecretFile), and long selections are cut.
import { isSecretFile } from '@codefree/agent/safety';

export const SELECTION_LIMIT = 20_000;

export class SecretFileError extends Error {
  override readonly name = 'SecretFileError';
  constructor(path: string) {
    super(`${path} holds secrets, so Codefree doesn't send it to a model.`);
  }
}

/** A Markdown code block that the text can't close early. */
function block(text: string, language = ''): string {
  const clipped =
    text.length > SELECTION_LIMIT
      ? `${text.slice(0, SELECTION_LIMIT)}\n… (${text.length - SELECTION_LIMIT} more characters not shown)`
      : text;
  const longest = Math.max(2, ...[...clipped.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${clipped}\n${fence}`;
}

const lines = (start: number, end: number) => (start === end ? `line ${start}` : `lines ${start}-${end}`);

/** `path` is relative to the workspace; lines count from 1. */
export function askAboutPrompt(input: {
  path: string;
  language: string;
  startLine: number;
  endLine: number;
  text: string;
  question: string;
}): string {
  if (isSecretFile(input.path)) throw new SecretFileError(input.path);
  const question = input.question.trim() || 'Explain this code.';
  return `${question}\n\nThis is ${input.path}, ${lines(input.startLine, input.endLine)}:\n${block(input.text, input.language)}`;
}

export function fixPrompt(input: {
  path: string;
  language: string;
  line: number;
  message: string;
  source?: string;
  code?: string | number;
  /** The lines around the problem. */
  text: string;
  startLine: number;
}): string {
  if (isSecretFile(input.path)) throw new SecretFileError(input.path);
  const origin = input.source ? ` (${input.source}${input.code !== undefined ? ` ${input.code}` : ''})` : '';
  const end = input.startLine + input.text.split('\n').length - 1;
  return [
    `Fix this problem in ${input.path} at line ${input.line}: ${input.message.trim()}${origin}`,
    '',
    `The code around it, ${lines(input.startLine, end)}:`,
    block(input.text, input.language),
    '',
    'Make the smallest change that fixes it.',
  ].join('\n');
}
