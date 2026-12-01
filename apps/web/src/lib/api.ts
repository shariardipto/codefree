// SPDX-License-Identifier: Apache-2.0
// Same-origin calls to the API with the session cookie (doc/08-data-api.md). Errors carry the API's code.

export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'offline', "Can't reach Codefree. Check your connection and try again.");
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = `The server answered ${res.status}.`;
    try {
      const body = (await res.json()) as {
        error?: { code?: string; message?: string } | string;
        message?: string;
      };
      if (typeof body.error === 'object') {
        code = body.error.code ?? code;
        message = body.error.message ?? message;
      } else if (typeof body.message === 'string') message = body.message;
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, code, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
