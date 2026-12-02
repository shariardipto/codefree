// SPDX-License-Identifier: Apache-2.0
// Providers, models and usage from the editor (doc/07-clients.md, VS Code; ADR-040): through the CLI the agent runs
// on, so what you connect here is what the agent uses. The CLI keeps the key (sealed on this machine, and on the
// account when it's signed in); the extension only passes it on, on stdin, never in arguments. No passphrase.
import { spawn } from 'node:child_process';

/** How to run the CLI: the binary (or a runtime) and the words before the command's own. */
export interface CliCommand {
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export class CliCommandError extends Error {
  override readonly name = 'CliCommandError';
}

/** Runs `codefree <words> --json` and parses its answer; a refusal becomes an error with the CLI's message. */
export function runJson<T>(cli: CliCommand, words: string[], stdin?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(cli.command, [...(cli.args ?? []), ...words, '--json'], {
      ...(cli.cwd ? { cwd: cli.cwd } : {}),
      env: { ...(cli.env ?? process.env), CI: 'true' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // A .cmd shim can only run through the shell; the words are fixed by this module, never user text.
      shell: /\.(cmd|bat)$/i.test(cli.command),
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-4000);
    });
    child.on('error', (error) =>
      reject(new CliCommandError(`The codefree CLI didn't start: ${error.message}`)),
    );
    child.on('exit', (code) => {
      const last = out.trim().split('\n').at(-1) ?? '';
      let body: unknown;
      try {
        body = JSON.parse(last);
      } catch {
        return reject(new CliCommandError(err.trim() || `The codefree CLI stopped (${code}).`));
      }
      const failure = (body as { error?: { message?: string } }).error;
      if (code !== 0 || failure)
        return reject(
          new CliCommandError(failure?.message ?? (err.trim() || `The codefree CLI stopped (${code}).`)),
        );
      resolve(body as T);
    });
    child.stdin.end(stdin ?? '');
  });
}

const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Connects a provider with the user's key: `codefree providers add <id> --key-stdin`; `custom` with an address for any
 * OpenAI-compatible API (`local` for one on this computer or network, like Ollama).
 */
export function connectProvider(
  cli: CliCommand,
  provider: string,
  key: string,
  options: { model?: string; baseUrl?: string; local?: boolean } = {},
): Promise<{ id: string; provider: string; models: number; billing_note?: string }> {
  if (!PROVIDER_ID.test(provider))
    return Promise.reject(new CliCommandError(`Not a provider id: ${provider}`));
  if (options.baseUrl !== undefined && !/^https?:\/\/\S+$/.test(options.baseUrl))
    return Promise.reject(new CliCommandError(`Not an address: ${options.baseUrl}`));
  const words = ['providers', 'add', provider, '--key-stdin'];
  if (options.baseUrl) words.push('--base-url', options.baseUrl);
  if (options.local) words.push('--local');
  // Naming a model skips asking the provider for its list (and the network) here.
  if (options.model) words.push('--no-test', '--model', options.model);
  return runJson(cli, words, `${key.trim()}\n`);
}

export interface ModelChoice {
  model: string;
  provider: string | null;
  connection: string;
  /** How it stays free (ADR-045): a free model, a free plan, or the user's own server. */
  free?: 'model' | 'plan' | 'own';
}

const FREE_LABEL = { model: 'free model', plan: 'free plan', own: 'your server' } as const;

/** The quick-pick line for a model: its provider and how it stays free. */
export const modelDescription = (m: ModelChoice) =>
  [m.provider ?? '', m.free ? FREE_LABEL[m.free] : ''].filter(Boolean).join(' · ');

/** The models the connected providers offer: `codefree models`. */
export const listModels = (cli: CliCommand) => runJson<ModelChoice[]>(cli, ['models']);

/** Picks the model to use: `codefree models use <model> --connection <id>`. */
export const useModel = (cli: CliCommand, choice: ModelChoice) =>
  runJson<{ model: string; profile: string }>(cli, [
    'models',
    'use',
    choice.model,
    '--connection',
    choice.connection,
  ]);

export interface UsageSummary {
  days: number;
  usage: Array<{
    provider: string;
    model: string;
    requests: number;
    input_tokens: number;
    output_tokens: number;
  }>;
  remaining: Array<{
    provider: string;
    balance?: { remaining: number; unit: string };
    free_tier?: { requests_left?: number; tokens_left?: number };
  }>;
}

/** This machine's usage and what's left: `codefree usage`. */
export const usageSummary = (cli: CliCommand, days = 7) =>
  runJson<UsageSummary>(cli, ['usage', '--days', String(days)]);

/** The usage summary in a few lines, for a message. */
export function describeUsage(summary: UsageSummary): string {
  const requests = summary.usage.reduce((n, u) => n + u.requests, 0);
  const tokens = summary.usage.reduce((n, u) => n + u.input_tokens + u.output_tokens, 0);
  const left = summary.remaining.map((r) =>
    r.balance
      ? `${r.provider}: ${r.balance.remaining} ${r.balance.unit} left`
      : `${r.provider}: ${r.free_tier?.requests_left ?? '?'} requests left today`,
  );
  return [
    `Last ${summary.days} days on this computer: ${requests} requests, ${tokens} tokens.`,
    ...left,
  ].join(' ');
}

export interface Answer {
  model: string;
  route: string;
  text: string;
  latency_ms: number;
  tokens?: { input: number; output: number };
}

/** One prompt to a model through the CLI's gateway, as the playground sends it (`codefree chat --json`). */
export const askModel = (
  cli: CliCommand,
  model: string,
  prompt: string,
  options: { system?: string; temperature?: number } = {},
) =>
  runJson<Answer>(cli, [
    'chat',
    prompt,
    '--model',
    model,
    ...(options.system ? ['--system', options.system] : []),
    ...(options.temperature !== undefined ? ['--temperature', String(options.temperature)] : []),
  ]);

/** The answer as Markdown, with the model that answered, its time and its tokens. */
export const describeAnswer = (prompt: string, a: Answer) =>
  `**You:** ${prompt}\n\n${a.text}\n\n_${a.route || a.model} · ${a.latency_ms} ms${a.tokens ? ` · ${a.tokens.input} in, ${a.tokens.output} out` : ''}_\n`;
