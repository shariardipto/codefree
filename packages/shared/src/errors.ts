// SPDX-License-Identifier: Apache-2.0
// Hosted API error codes and body format (doc/08-data-api.md, errors).

export const ERROR_STATUS = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid_request: 400,
  stale_vault: 409,
  /** A write carried a version that's no longer current (If-Match): read again and re-apply (ADR-042). */
  version_conflict: 412,
  item_too_large: 413,
  quota_exceeded: 413,
  rate_limited: 429,
  daily_quota: 429,
  internal: 500,
  /** The server lacks something it needs, such as KEY_ENCRYPTION_KEY (ADR-041). */
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorBody {
  error: { code: ErrorCode; message: string; retry_after?: number };
}

/** Typed error whose `code` maps 1:1 to an API error code. Never put secrets in `message`. */
export class CodefreeError extends Error {
  readonly code: ErrorCode;
  /** Seconds the client should wait before retrying (429s). */
  readonly retryAfter: number | undefined;

  constructor(code: ErrorCode, message: string, options?: { retryAfter?: number; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'CodefreeError';
    this.code = code;
    this.retryAfter = options?.retryAfter;
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }

  toBody(): ErrorBody {
    const body: ErrorBody = { error: { code: this.code, message: this.message } };
    if (this.retryAfter !== undefined) body.error.retry_after = this.retryAfter;
    return body;
  }
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_STATUS, value);
}

/** Map any thrown value to a safe body. Unknown errors become `internal` with no internals exposed. */
export function toErrorBody(err: unknown): { status: number; body: ErrorBody } {
  if (err instanceof CodefreeError) return { status: err.status, body: err.toBody() };
  return { status: 500, body: { error: { code: 'internal', message: 'Internal error' } } };
}

/** Seconds from `now` until the next 00:00 UTC, when the Workers Free daily limits reset. */
export function secondsUntilUtcMidnight(now: Date = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}
