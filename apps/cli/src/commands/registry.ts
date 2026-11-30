// SPDX-License-Identifier: Apache-2.0
// `codefree registry` (ADR-038; doc/07-clients.md): provider, tool and MCP server manifests added on this device.
// REVIEW REQUIRED (the rules are in ../manifests.ts).
//   add <file>     a manifest from a YAML or JSON file, checked against the registry's schema; kept on this device
//   list           the ones added here, and whether each still passes
//   remove <id>    takes one away (--kind when two kinds share the id)
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { clientSchema as c } from '@codefree/db/client';
import { and, eq } from 'drizzle-orm';
import { parse } from 'yaml';
import { flag } from '../args.js';
import { cachedCatalog } from '../catalog.js';
import { CliError, ExitCode, usageError } from '../errors.js';
import { reloadGateway } from '../gateway-reload.js';
import {
  checkManifest,
  KIND_NAMES,
  localManifests,
  type ManifestKind,
  manifestProblem,
} from '../manifests.js';
import { type Ctx, emit } from './common.js';

const USAGE = `Usage:
  codefree registry add <file>                     a provider, tool or MCP server manifest (YAML or JSON)
  codefree registry list
  codefree registry remove <id> [--kind provider|tool|mcp]`;

/** A manifest is a page of YAML; anything much bigger isn't one. */
const MAX_BYTES = 256 * 1024;

const NEXT: Readonly<Record<ManifestKind, (id: string) => string>> = {
  provider: (id) => `Connect it with \`codefree providers add ${id}\`.`,
  tool: (id) => `Set it up with \`codefree setup ${id}\`; it asks before writing anything.`,
  mcp: (id) => `Add it with \`codefree mcp add <name> --from ${id}\`.`,
};

const catalogIds = async (ctx: Ctx) => (await cachedCatalog(ctx.services))?.providers.map((p) => p.id) ?? [];

export async function registry(ctx: Ctx, action: string | undefined, words: string[]): Promise<void> {
  const { services } = ctx;
  const db = await services.db();
  switch (action) {
    case 'add': {
      const file = words[0];
      if (!file) throw usageError(USAGE);
      const path = resolve(services.cwd ?? process.cwd(), file);
      const info = await stat(path).catch(() => undefined);
      if (!info?.isFile()) throw new CliError(`No file ${file}.`, ExitCode.usage, 'not_found');
      if (info.size > MAX_BYTES)
        throw usageError(`${file} is too big for a manifest (${MAX_BYTES / 1024} KB at most).`);
      let value: unknown;
      try {
        value = parse(await readFile(path, 'utf8'));
      } catch (error) {
        throw usageError(
          `${file} isn't YAML or JSON: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const manifest = checkManifest(value, await catalogIds(ctx));
      const where = and(eq(c.localManifest.kind, manifest.kind), eq(c.localManifest.id, manifest.id));
      const [existing] = await db.select().from(c.localManifest).where(where);
      const row = {
        kind: manifest.kind,
        id: manifest.id,
        data: manifest.data,
        addedAt: services.clock.now(),
      };
      await db
        .insert(c.localManifest)
        .values(row)
        .onConflictDoUpdate({ target: [c.localManifest.kind, c.localManifest.id], set: row });
      await reloadGateway(services);
      emit(
        ctx,
        { id: manifest.id, kind: manifest.kind, name: manifest.name, replaced: existing !== undefined },
        () =>
          `${existing ? 'Replaced' : 'Added'} the ${KIND_NAMES[manifest.kind]} ${manifest.name} (${manifest.id}), on this device only. ${NEXT[manifest.kind](manifest.id)}`,
      );
      return;
    }
    case undefined:
    case 'list': {
      const ids = await catalogIds(ctx);
      const list = (await localManifests(db)).map((row) => {
        const problem = manifestProblem(row.data, ids);
        const name = (row.data as { name?: string }).name ?? row.id;
        return {
          id: row.id,
          kind: row.kind,
          name,
          ok: problem === undefined,
          ...(problem ? { problem } : {}),
        };
      });
      emit(ctx, list, () =>
        list.length === 0
          ? 'No manifests added on this device. Add one with `codefree registry add <file>`.'
          : list
              .map(
                (m) =>
                  `${m.id}  ${KIND_NAMES[m.kind]}  ${m.name}${m.problem ? `\n  FAIL: ${m.problem}` : ''}`,
              )
              .join('\n'),
      );
      return;
    }
    case 'remove': {
      const id = words[0];
      if (!id) throw usageError(USAGE);
      const kind = flag(ctx.args, 'kind') as ManifestKind | undefined;
      if (kind && !(kind in KIND_NAMES)) throw usageError('--kind is provider, tool or mcp.');
      const found = (await localManifests(db)).filter((m) => m.id === id && (!kind || m.kind === kind));
      if (found.length === 0)
        throw new CliError(
          `No manifest ${id} on this device. See \`codefree registry list\`.`,
          ExitCode.usage,
          'not_found',
        );
      if (found.length > 1)
        throw usageError(
          `${id} is both a ${found.map((m) => KIND_NAMES[m.kind]).join(' and a ')}: add --kind.`,
        );
      const [gone] = found as [(typeof found)[number]];
      await db
        .delete(c.localManifest)
        .where(and(eq(c.localManifest.kind, gone.kind), eq(c.localManifest.id, gone.id)));
      if (gone.kind === 'tool')
        await db.delete(c.localToolApproval).where(eq(c.localToolApproval.toolId, gone.id));
      await reloadGateway(services);
      emit(
        ctx,
        { removed: gone.id, kind: gone.kind },
        () => `Removed the ${KIND_NAMES[gone.kind]} ${gone.id} from this device.`,
      );
      return;
    }
    default:
      throw usageError(USAGE);
  }
}
