// SPDX-License-Identifier: Apache-2.0
// Exit codes (doc/07-clients.md, CLI conventions) and the error every command throws for an expected failure.

export const ExitCode = {
  ok: 0,
  error: 1,
  usage: 2,
  authRequired: 3,
  quotaOrPaused: 4,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

export class CliError extends Error {
  override readonly name = 'CliError';
  constructor(
    message: string,
    readonly exitCode: ExitCode = ExitCode.error,
    /** A machine-readable code for --json output. */
    readonly code = 'error',
    /** The command already reported this in its own output; only the exit code is left to set. */
    readonly reported = false,
  ) {
    super(message);
  }
}

export const usageError = (message: string) => new CliError(message, ExitCode.usage, 'usage');
export const signInRequired = () =>
  new CliError('Not signed in. Run `codefree login` first.', ExitCode.authRequired, 'auth_required');
export const unlockRequired = () =>
  new CliError('The vault is locked. Run `codefree unlock` first.', ExitCode.authRequired, 'locked');
