// SPDX-License-Identifier: Apache-2.0
// Signing the editor in (doc/05-accounts-sync.md, device sessions; doc/02-architecture.md, F6). REVIEW REQUIRED.
//   1. begin(): a random state and PKCE verifier. The browser opens <server>/connect/vscode?state=&challenge=.
//   2. The signed-in web app shows a code, and opens vscode://codefree.codefree/connect?code=&state=.
//   3. finish: the state must be the one this editor made. The code, state and verifier are exchanged for a session
//      of the editor's own (device kind vscode), kept in SecretStorage. A pasted code finishes the same way.
// The verifier never leaves this process until the exchange; the server burns a code on its first use.

/** The part of vscode.SecretStorage this uses. */
export interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface EditorSession {
  server: string;
  token: string;
  deviceId: string;
  expiresAt: number;
}

export interface Account {
  email: string;
  name: string | null;
}

export class ConnectError extends Error {
  override readonly name = 'ConnectError';
}

export const SESSION_KEY = 'codefree.session';
/** As long as the server keeps a connect code. */
export const PENDING_TTL_MS = 10 * 60 * 1000;

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const randomText = (bytes: number) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function s256(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => undefined)) as { error?: { message?: string } } | undefined;
  return body?.error?.message ?? `${fallback} (HTTP ${res.status}).`;
}

export interface ConnectOptions {
  secrets: SecretStore;
  fetch?: typeof fetch;
  now?: () => number;
  /** vscode.env.uriScheme: the web app sends the code back to this editor (`vscode`, `vscode-insiders`). */
  editor?: string;
  /** The name the device list shows, e.g. "VS Code on Windows". */
  deviceName?: string;
}

export class Connect {
  private pending?: { server: string; state: string; verifier: string; startedAt: number };
  private readonly fetch: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly options: ConnectOptions) {
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** Starts a sign-in on `server`; returns the page to open in the browser. */
  async begin(server: string): Promise<string> {
    const state = randomText(32);
    const verifier = randomText(48);
    this.pending = { server, state, verifier, startedAt: this.now() };
    const url = new URL('/connect/vscode', server);
    url.searchParams.set('state', state);
    url.searchParams.set('challenge', await s256(verifier));
    if (this.options.editor && this.options.editor !== 'vscode')
      url.searchParams.set('editor', this.options.editor);
    return url.href;
  }

  /** True while a sign-in waits for its code. */
  get waiting(): boolean {
    return this.pending !== undefined && this.now() - this.pending.startedAt <= PENDING_TTL_MS;
  }

  /** The URI handler's query: `code=…&state=…`. */
  finishFromUri(query: string): Promise<EditorSession> {
    const params = new URLSearchParams(query);
    return this.finish(params.get('code') ?? '', params.get('state') ?? '');
  }

  /** A code pasted from the web page, for the sign-in this editor started. */
  finishWithCode(code: string): Promise<EditorSession> {
    return this.finish(code, this.pending?.state ?? '');
  }

  private async finish(code: string, state: string): Promise<EditorSession> {
    const pending = this.pending;
    if (!pending || !this.waiting)
      throw new ConnectError('No sign-in is waiting for a code. Start again with "Codefree: Sign in".');
    if (!sameText(state, pending.state))
      throw new ConnectError('That link belongs to another sign-in. Start again with "Codefree: Sign in".');
    const res = await this.fetch(new URL('/api/v1/connect/exchange', pending.server), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: code.trim(),
        state,
        verifier: pending.verifier,
        ...(this.options.deviceName ? { name: this.options.deviceName } : {}),
      }),
    });
    if (!res.ok) throw new ConnectError(await errorOf(res, 'Sign-in failed'));
    const body = (await res.json()) as { token?: unknown; device_id?: unknown; expires_at?: unknown };
    if (
      typeof body.token !== 'string' ||
      typeof body.device_id !== 'string' ||
      typeof body.expires_at !== 'number'
    )
      throw new ConnectError('The server sent an unexpected reply.');
    this.pending = undefined;
    const session: EditorSession = {
      server: pending.server,
      token: body.token,
      deviceId: body.device_id,
      expiresAt: body.expires_at,
    };
    await this.options.secrets.store(SESSION_KEY, JSON.stringify(session));
    return session;
  }

  async session(): Promise<EditorSession | undefined> {
    const stored = await this.options.secrets.get(SESSION_KEY);
    if (!stored) return undefined;
    try {
      const session = JSON.parse(stored) as EditorSession;
      return typeof session.token === 'string' && typeof session.server === 'string' ? session : undefined;
    } catch {
      return undefined;
    }
  }

  /** Who the session belongs to. A session the server no longer knows (revoked, expired) is forgotten. */
  async account(): Promise<Account | undefined> {
    const session = await this.session();
    if (!session) return undefined;
    // The app-start call every client makes; editor sessions may read the settings but not manage the account.
    const res = await this.fetch(new URL('/api/v1/bootstrap', session.server), {
      headers: { authorization: `Bearer ${session.token}` },
    });
    if (res.status === 401) {
      await this.options.secrets.delete(SESSION_KEY);
      return undefined;
    }
    if (!res.ok) throw new ConnectError(await errorOf(res, 'Could not reach Codefree'));
    const { account } = (await res.json()) as { account: { email: string; name: string | null } };
    return { email: account.email, name: account.name };
  }

  /** Ends the session on the server (best effort) and forgets it here. */
  async signOut(): Promise<void> {
    const session = await this.session();
    this.pending = undefined;
    if (!session) return;
    await this.fetch(new URL('/api/auth/sign-out', session.server), {
      method: 'POST',
      headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => undefined);
    await this.options.secrets.delete(SESSION_KEY);
  }
}
