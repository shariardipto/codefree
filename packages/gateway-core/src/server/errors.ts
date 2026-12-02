// SPDX-License-Identifier: Apache-2.0
// Gateway errors in the client's own wire format (doc/04-gateway.md: OpenAI or Anthropic error objects).
import type { FormatId } from '@codefree/canonical';

export type GatewayErrorType =
  | 'invalid_request'
  | 'authentication'
  | 'permission'
  | 'not_found'
  | 'rate_limited'
  | 'overloaded'
  | 'upstream';

const STATUS: Readonly<Record<GatewayErrorType, number>> = {
  invalid_request: 400,
  authentication: 401,
  permission: 403,
  not_found: 404,
  rate_limited: 429,
  overloaded: 503,
  upstream: 502,
};

/** The HTTP status a client gets for an error of this type. */
export const statusOf = (type: GatewayErrorType): number => STATUS[type];

const OPENAI_TYPE: Readonly<Record<GatewayErrorType, string>> = {
  invalid_request: 'invalid_request_error',
  authentication: 'authentication_error',
  permission: 'permission_error',
  not_found: 'not_found_error',
  rate_limited: 'rate_limit_error',
  overloaded: 'server_error',
  upstream: 'server_error',
};

const ANTHROPIC_TYPE: Readonly<Record<GatewayErrorType, string>> = {
  invalid_request: 'invalid_request_error',
  authentication: 'authentication_error',
  permission: 'permission_error',
  not_found: 'not_found_error',
  rate_limited: 'rate_limit_error',
  overloaded: 'overloaded_error',
  upstream: 'api_error',
};

export class GatewayError extends Error {
  override readonly name = 'GatewayError';
  constructor(
    readonly type: GatewayErrorType,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export function errorResponse(
  format: FormatId | 'plain',
  error: GatewayError,
  headers: Record<string, string> = {},
): Response {
  const body =
    format === 'anthropic-messages'
      ? { type: 'error', error: { type: ANTHROPIC_TYPE[error.type], message: error.message } }
      : { error: { message: error.message, type: OPENAI_TYPE[error.type], code: error.type, param: null } };
  return new Response(JSON.stringify(body), {
    status: STATUS[error.type],
    headers: {
      'content-type': 'application/json',
      ...(error.retryAfterSeconds === undefined ? {} : { 'retry-after': String(error.retryAfterSeconds) }),
      ...headers,
    },
  });
}
