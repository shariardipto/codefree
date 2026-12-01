// SPDX-License-Identifier: Apache-2.0
// The settings document and provider keys (P5-04; ADR-041, ADR-042), on workerd (D1) and Node (SQLite) alike.
import { serverSchema as s } from '@codefree/db';
import { emptySettings, type Settings } from '@codefree/sync';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { type Harness, req, seedSession, seedUser } from './api.suite.js';

export const GROQ_KEY = 'gsk_test_0123456789abcdefghijklmnop';

const withConnection: Settings = {
  ...emptySettings(),
  connections: [{ id: 'c-groq', provider: 'groq', label: 'Groq', enabled: true, model: 'llama-3.3-70b' }],
};

export function settingsSuite(runtime: string, h: () => Harness) {
  const as = (token: string, init: RequestInit = {}) => ({
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) },
  });
  const get = (token: string, path = '/api/v1/settings', headers: Record<string, string> = {}) =>
    h().fetch(req(path, as(token, { headers })));
  const put = (token: string, settings: unknown, version?: string) =>
    h().fetch(
      req('/api/v1/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings }),
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(version !== undefined ? { 'if-match': `"${version}"` } : {}),
        },
      }),
    );
  const putKey = (token: string, ref: string, key: string) =>
    h().fetch(
      req(`/api/v1/keys/${encodeURIComponent(ref)}`, {
        method: 'PUT',
        body: JSON.stringify({ key }),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      }),
    );
  const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

  describe(`settings API on ${runtime}`, () => {
    it('reads an empty document first, writes with the version read, and answers 304 when nothing changed', async () => {
      const db = h().db();
      await seedUser(db, 's1', 'set@example.com');
      await seedSession(db, 's1', 'cli', 'tok-s1-cli');
      expect((await h().fetch(req('/api/v1/settings'))).status).toBe(401);
      const first = await get('tok-s1-cli');
      expect(first.status).toBe(200);
      expect(first.headers.get('etag')).toBe('"0"');
      expect(await first.json()).toEqual({ settings: emptySettings(), version: '0', keys: [], lists: {} });

      const saved = await put('tok-s1-cli', withConnection, '0');
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({ version: '1' });
      const read = await get('tok-s1-cli');
      expect(await read.json()).toMatchObject({ settings: withConnection, version: '1' });
      const same = await get('tok-s1-cli', '/api/v1/settings', { 'if-none-match': '"1"' });
      expect(same.status).toBe(304);
      expect(await same.text()).toBe('');
    });

    it('refuses a stale version, a missing If-Match, a bad document and one past 8 KB', async () => {
      const db = h().db();
      await seedUser(db, 's2', 'conflict@example.com');
      await seedSession(db, 's2', 'cli', 'tok-s2-cli');
      expect((await put('tok-s2-cli', withConnection, '0')).status).toBe(200);
      // Another device wrote version 1 already.
      const stale = await put('tok-s2-cli', emptySettings(), '0');
      expect(stale.status).toBe(412);
      expect(await code(stale)).toBe('version_conflict');
      expect((await put('tok-s2-cli', emptySettings(), '7')).status).toBe(412);
      expect((await put('tok-s2-cli', emptySettings())).status).toBe(400);
      expect((await put('tok-s2-cli', { format: 9 }, '1')).status).toBe(400);
      const big: Settings = {
        ...emptySettings(),
        connections: Array.from({ length: 50 }, (_, i) => ({
          id: `c${i}`,
          provider: 'openrouter',
          label: 'OpenRouter',
          enabled: true,
          models: Array.from({ length: 5 }, (_, j) => `a-fairly-long-model-name-${j}`),
        })),
      };
      const tooBig = await put('tok-s2-cli', big, '1');
      expect(tooBig.status).toBe(413);
      expect((await get('tok-s2-cli').then((r) => r.json())) as { version: string }).toMatchObject({
        version: '1',
      });
    });

    it('seals keys: the website gets hints only, a device gets the values, and D1 holds ciphertext', async () => {
      const db = h().db();
      await seedUser(db, 's3', 'keys@example.com');
      await seedSession(db, 's3', 'web', 'tok-s3-web');
      await seedSession(db, 's3', 'cli', 'tok-s3-cli');
      const added = await putKey('tok-s3-web', 'c-groq', `  ${GROQ_KEY}\n`);
      expect(added.status).toBe(200);
      expect(await added.json()).toEqual({ ref: 'c-groq', hint: 'mnop', version: '1' });
      expect((await putKey('tok-s3-cli', 'mcp:search:SEARCH_KEY', 'sk-search-1')).status).toBe(200);

      const [row] = await db.select().from(s.providerKey).where(eq(s.providerKey.ref, 'c-groq'));
      expect(row?.sealed).toMatch(/^k1\./);
      expect(JSON.stringify(row)).not.toContain(GROQ_KEY);

      const web = await get('tok-s3-web', '/api/v1/settings?keys=1');
      expect(await web.json()).toMatchObject({
        version: '2',
        keys: [
          { ref: 'c-groq', hint: 'mnop' },
          { ref: 'mcp:search:SEARCH_KEY', hint: 'ch-1' },
        ],
      });
      expect(
        JSON.stringify(await get('tok-s3-web', '/api/v1/settings?keys=1').then((r) => r.json())),
      ).not.toContain(GROQ_KEY);
      const cli = await get('tok-s3-cli', '/api/v1/settings?keys=1');
      expect(cli.headers.get('etag')).toBe('"2-k"');
      expect(((await cli.json()) as { keys: unknown[] }).keys).toEqual([
        { ref: 'c-groq', hint: 'mnop', value: GROQ_KEY },
        { ref: 'mcp:search:SEARCH_KEY', hint: 'ch-1', value: 'sk-search-1' },
      ]);
      // A 304 for the version without keys never stands in for one with them.
      expect((await get('tok-s3-cli', '/api/v1/settings?keys=1', { 'if-none-match': '"2"' })).status).toBe(
        200,
      );
      expect((await get('tok-s3-cli', '/api/v1/settings?keys=1', { 'if-none-match': '"2-k"' })).status).toBe(
        304,
      );
      // A key change bumps the version: a write from before it conflicts.
      expect((await put('tok-s3-cli', withConnection, '1')).status).toBe(412);

      const removed = await h().fetch(req('/api/v1/keys/c-groq', as('tok-s3-cli', { method: 'DELETE' })));
      expect(await removed.json()).toEqual({ removed: 'c-groq', version: '3' });
      expect(
        (await h().fetch(req('/api/v1/keys/c-groq', as('tok-s3-cli', { method: 'DELETE' })))).status,
      ).toBe(404);
      expect((await putKey('tok-s3-cli', 'not a ref', 'x')).status).toBe(400);
      expect((await putKey('tok-s3-cli', 'c-empty', '   ')).status).toBe(400);
    });

    it('never logs a key, when it works or when it fails (Gate F5)', async () => {
      const db = h().db();
      await seedUser(db, 's6', 'logs@example.com');
      await seedSession(db, 's6', 'cli', 'tok-s6-cli');
      const logged: string[] = [];
      const text = (value: unknown) =>
        value instanceof Error
          ? `${value.message} ${value.stack ?? ''}`
          : typeof value === 'string'
            ? value
            : (JSON.stringify(value) ?? String(value));
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
          logged.push(args.map(text).join(' '));
        }),
      );
      try {
        expect((await putKey('tok-s6-cli', 'c-groq', GROQ_KEY)).status).toBe(200);
        expect((await get('tok-s6-cli', '/api/v1/settings?keys=1')).status).toBe(200);
        // Refusals: a key past the size limit, a bad reference, a session that isn't one.
        expect((await putKey('tok-s6-cli', 'c-groq', `${GROQ_KEY}${'x'.repeat(5000)}`)).status).toBe(400);
        expect((await putKey('tok-s6-cli', 'Not A Ref', GROQ_KEY)).status).toBe(400);
        expect((await putKey('not-a-session', 'c-groq', GROQ_KEY)).status).toBe(401);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const all = logged.join('\n');
      expect(all).not.toContain(GROQ_KEY);
      expect(all).not.toContain(GROQ_KEY.slice(0, 12));
    });

    it('keeps each account to itself, and deleting the account takes its settings and keys', async () => {
      const db = h().db();
      await seedUser(db, 's4', 'one@example.com');
      await seedUser(db, 's5', 'two@example.com');
      await seedSession(db, 's4', 'web', 'tok-s4-web');
      await seedSession(db, 's5', 'cli', 'tok-s5-cli');
      expect((await put('tok-s4-web', withConnection, '0')).status).toBe(200);
      expect((await putKey('tok-s4-web', 'c-groq', GROQ_KEY)).status).toBe(200);
      expect(await get('tok-s5-cli', '/api/v1/settings?keys=1').then((r) => r.json())).toEqual({
        settings: emptySettings(),
        version: '0',
        keys: [],
        lists: {},
      });
      const deleted = await h().fetch(
        req('/api/v1/me', {
          method: 'DELETE',
          body: JSON.stringify({ confirm: 'one@example.com' }),
          headers: { authorization: 'Bearer tok-s4-web', 'content-type': 'application/json' },
        }),
      );
      expect(deleted.status).toBe(200);
      expect(await db.select().from(s.userSettings).where(eq(s.userSettings.userId, 's4'))).toEqual([]);
      expect(await db.select().from(s.providerKey).where(eq(s.providerKey.userId, 's4'))).toEqual([]);
    });
  });
}
