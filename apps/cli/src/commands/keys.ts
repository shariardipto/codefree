// SPDX-License-Identifier: Apache-2.0
// `codefree keys` (ADR-046, ADR-050; doc/07-clients.md, keys): the user's provider keys, one per connection.
//   add <provider>          another key: a new connection, so the gateway rotates between a provider's keys
//   list                    each key's provider, hint, health (the server's last model list) and monthly caps
//   test [connection]       lists models with each key from this computer, straight from the provider
//   import <file>           keys from an env file (GROQ_API_KEY=…) or JSON ({"groq": "…"} or an export)
//   export <file> [--yes]   every key in plain text, to the file named and nowhere else, after a warning
//   cap <connection> [--requests N] [--tokens N] [--off]   monthly caps on one key, counted on each device
import { readFile, writeFile } from 'node:fs/promises';
import { catalogProvider } from '@codefree/catalog';
import { PROVIDERS } from '@codefree/registry';
import { type Connection, parseKeyFile as parseKeys } from '@codefree/sync';
import { flag, has } from '../args.js';
import { loadCliCatalog } from '../catalog.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { ask } from '../io.js';
import { getMeta } from '../local.js';
import { localProviders } from '../manifests.js';
import { endpointFor, isFreeModel } from '../resolver-data.js';
import { cachedSettings, changeSettings, keyValue } from '../settings-sync.js';
import { type Ctx, emit } from './common.js';
import { discover, providersAdd } from './data.js';

const USAGE =
  'Usage: codefree keys add <provider> | list | test [connection] | import <file> | export <file> [--yes] | cap <connection> [--requests N] [--tokens N] [--off]';

/** A connection by id, label or provider id (the first match). */
function connectionOf(connections: readonly Connection[], ref: string | undefined): Connection {
  const found =
    connections.find((c) => c.id === ref) ??
    connections.find((c) => c.label.toLowerCase() === ref?.toLowerCase()) ??
    connections.find((c) => c.provider === ref);
  if (!found) throw usageError(`No connection called '${ref ?? ''}'. See \`codefree keys list\`.`);
  return found;
}

/** The keys in an import file, matched to the registry's providers. */
export const parseKeyFile = (text: string) =>
  parseKeys(
    text,
    PROVIDERS.map((p) => p.id),
  );

export async function keys(ctx: Ctx, action: string | undefined, target: string | undefined): Promise<void> {
  const { services } = ctx;
  const db = await services.db();
  const { settings } = await cachedSettings(db);
  switch (action) {
    case 'add':
      // Another key for a provider is another connection: the gateway rotates between them (ADR-050).
      return providersAdd(ctx, target);
    case 'list':
    case undefined: {
      const lists =
        (await getMeta<Record<string, { models: string[]; error?: string; listed_at: number }>>(
          db,
          'model_lists',
        )) ?? {};
      const hints = new Map(
        await Promise.all(
          settings.connections.map(
            async (c) => [c.id, c.key_hint ?? ((await keyValue(services, c.id)) ? '…' : null)] as const,
          ),
        ),
      );
      const rows = settings.connections.map((c) => ({
        connection: c.id,
        provider: c.provider,
        label: c.label,
        key: hints.get(c.id) ?? null,
        health: lists[c.id]
          ? {
              ok: !lists[c.id]?.error,
              checked: new Date(lists[c.id]?.listed_at ?? 0).toISOString(),
              ...(lists[c.id]?.error ? { error: lists[c.id]?.error } : {}),
              free_models: lists[c.id]?.models.length ?? 0,
            }
          : null,
        ...(c.caps ? { caps: c.caps } : {}),
        ...(c.paid_plan ? { paid_plan: c.paid_plan } : {}),
      }));
      emit(ctx, rows, () =>
        rows.length === 0
          ? 'No keys yet. Add one with `codefree keys add <provider>`.'
          : rows
              .map((r) => {
                const health = r.health
                  ? r.health.ok
                    ? `ok, ${r.health.free_models} free models`
                    : `failing: ${r.health.error}`
                  : 'not checked yet';
                const caps = r.caps
                  ? `  caps: ${r.caps.requests_per_month ?? '∞'} requests, ${r.caps.tokens_per_month ?? '∞'} tokens a month`
                  : '';
                return `${r.label} (${r.provider})  key ${r.key ?? 'none'}  ${health}${caps}${r.paid_plan ? '  ⚠ looks like a paid plan' : ''}`;
              })
              .join('\n'),
      );
      return;
    }
    case 'test': {
      const { catalog } = await loadCliCatalog(services, ctx.args);
      const added = await localProviders(db);
      const targets = target ? [connectionOf(settings.connections, target)] : settings.connections;
      const results: Array<
        | { connection: string; label: string; ok: true; models: number; free_models: number }
        | { connection: string; label: string; ok: false; error: string }
      > = [];
      for (const c of targets) {
        const endpoint = endpointFor(c.provider, c.base_url ?? null, added);
        if (!endpoint) continue;
        const key = await keyValue(services, c.id);
        try {
          const ids = await discover(ctx, endpoint, key);
          const listed = catalogProvider(catalog, c.provider);
          const free = listed ? ids.filter((id) => isFreeModel(listed, id)).length : ids.length;
          results.push({ connection: c.id, label: c.label, ok: true, models: ids.length, free_models: free });
        } catch (error) {
          results.push({
            connection: c.id,
            label: c.label,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      emit(
        ctx,
        results,
        () =>
          results
            .map((r) => (r.ok ? `${r.label}: ok, ${r.free_models} free models` : `${r.label}: ${r.error}`))
            .join('\n') || 'No keys to test.',
      );
      if (results.some((r) => !r.ok))
        throw new CliError('A key failed its test.', ExitCode.error, 'key_test_failed');
      return;
    }
    case 'import': {
      if (!target) throw usageError(USAGE);
      const found = parseKeyFile(await readFile(target, 'utf8'));
      if (found.length === 0) throw usageError('No keys found in that file.');
      const done: string[] = [];
      for (const k of found) {
        await providersAdd(
          {
            ...ctx,
            args: {
              ...ctx.args,
              flags: new Map([...ctx.args.flags].filter(([n]) => n === 'no-test' || n === 'json')),
            },
          },
          k.provider,
          k.key,
        );
        done.push(k.provider);
      }
      emit(
        ctx,
        { imported: done },
        () => `Imported ${done.length} key${done.length === 1 ? '' : 's'}: ${done.join(', ')}.`,
      );
      return;
    }
    case 'export': {
      if (!target) throw usageError(USAGE);
      if (!has(ctx.args, 'yes')) {
        const answer = services.io.interactive
          ? await ask(
              services.io,
              `This writes every key in plain text to ${target}. Type yes to go on: `,
              '--yes',
            )
          : '';
        if (answer.trim().toLowerCase() !== 'yes')
          throw usageError(
            'Nothing written. The file would hold your keys in plain text: add --yes to write it.',
          );
      }
      const out = [];
      for (const c of settings.connections) {
        const key = await keyValue(services, c.id);
        if (key)
          out.push({
            provider: c.provider,
            label: c.label,
            ...(c.base_url ? { base_url: c.base_url } : {}),
            key,
          });
      }
      // Only the file named, readable by this user only.
      await writeFile(target, `${JSON.stringify({ format: 'codefree-keys', keys: out }, null, 2)}\n`, {
        mode: 0o600,
      });
      emit(
        ctx,
        { exported: out.length, file: target },
        () => `Wrote ${out.length} keys to ${target}. Keep it safe, and delete it when done.`,
      );
      return;
    }
    case 'cap': {
      const c = connectionOf(settings.connections, target);
      const number = (name: string) => {
        const value = flag(ctx.args, name);
        if (value === undefined) return undefined;
        const n = Number(value);
        if (!Number.isInteger(n) || n <= 0) throw usageError(`--${name} takes a whole number above 0.`);
        return n;
      };
      const requests = number('requests');
      const tokens = number('tokens');
      const caps = has(ctx.args, 'off')
        ? null
        : {
            ...(requests ? { requests_per_month: requests } : {}),
            ...(tokens ? { tokens_per_month: tokens } : {}),
          };
      if (caps && Object.keys(caps).length === 0) throw usageError(USAGE);
      await changeSettings(ctx, [{ op: 'set_caps', id: c.id, caps }]);
      emit(ctx, { connection: c.id, caps }, () =>
        caps
          ? `${c.label}: at most ${caps.requests_per_month ?? '∞'} requests and ${caps.tokens_per_month ?? '∞'} tokens a month.`
          : `${c.label}: no caps.`,
      );
      return;
    }
    default:
      throw usageError(USAGE);
  }
}
