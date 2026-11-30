// SPDX-License-Identifier: Apache-2.0
// Plugins (ADR-038; doc/04-gateway.md, Plugins): provider, tool and MCP server manifests the user adds on this device
// with `codefree registry add <file>`. REVIEW REQUIRED. A manifest is data, checked against the registry's own schemas:
//   - It lives in this device's database. It is never synced, and Codefree never fetches one from a URL.
//   - Its id can't be one the registry or the catalog has, so it can't send a known provider's key to another URL.
//   - A local provider always goes through the URL guard, like a custom endpoint (resolver-data.ts).
//   - A local tool writes only a config file inside the home folder, and runs only a command on PATH. `setup` and
//     `launch` use it only after the user approves both on this device; the approval is a fingerprint of them, so a
//     changed manifest asks again.
//   - A local MCP server manifest only fills in `mcp add --from`; the server's own approval still applies (ADR-030).
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import {
  MCP_SERVERS,
  type McpManifest,
  PROVIDERS,
  type ProviderInfo,
  TOOLS,
  type ToolInfo,
} from '@codefree/registry';
import mcpSchema from '@codefree/registry/schema/mcp.schema.json' with { type: 'json' };
import providerSchema from '@codefree/registry/schema/provider.schema.json' with { type: 'json' };
import toolSchema from '@codefree/registry/schema/tool.schema.json' with { type: 'json' };
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { eq } from 'drizzle-orm';
import { has, type ParsedArgs } from './args.js';
import { CliError, ExitCode } from './errors.js';
import { ask } from './io.js';
import { checkServer, commandLine } from './mcp/config.js';
import type { Services } from './services.js';

export type ManifestKind = 'provider' | 'tool' | 'mcp';
export const KIND_NAMES: Readonly<Record<ManifestKind, string>> = {
  provider: 'provider',
  tool: 'tool',
  mcp: 'MCP server',
};

/** The status a local provider gets: never one the registry uses, so the resolver can tell them apart. */
export const LOCAL_STATUS = 'local-manifest';
export const isLocalProvider = (info: ProviderInfo | undefined): boolean => info?.status === LOCAL_STATUS;

/** A tool, marked when it comes from a manifest added on this device. */
export type KnownTool = ToolInfo & { local?: true };

// CJS interop: both packages ship `module.exports.default`.
const Ajv2020 = (Ajv2020Module as unknown as { default?: typeof Ajv2020Module }).default ?? Ajv2020Module;
const addFormats =
  (addFormatsModule as unknown as { default?: typeof addFormatsModule }).default ?? addFormatsModule;

let validators: Record<ManifestKind, ReturnType<InstanceType<typeof Ajv2020>['compile']>> | undefined;
let ajv: InstanceType<typeof Ajv2020> | undefined;
/** The registry's schemas, compiled on first use. */
function validator(kind: ManifestKind) {
  if (!validators || !ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    validators = {
      provider: ajv.compile(providerSchema),
      tool: ajv.compile(toolSchema),
      mcp: ajv.compile(mcpSchema),
    };
  }
  return { validate: validators[kind], ajv };
}

/** What a manifest is: an MCP server has a command, a tool has a config, a provider has auth. */
function kindOf(data: Record<string, unknown>): ManifestKind | undefined {
  if ('command' in data) return 'mcp';
  if ('config' in data) return 'tool';
  if ('auth' in data || 'discovery' in data) return 'provider';
  return undefined;
}

/** Ids a manifest of this kind can't take: the registry's, the catalog's and the CLI's own. */
function takenIds(kind: ManifestKind, catalogIds: readonly string[]): ReadonlySet<string> {
  if (kind === 'provider') return new Set([...PROVIDERS.map((p) => p.id), ...catalogIds, 'custom']);
  if (kind === 'tool') return new Set([...TOOLS.map((t) => t.id), 'generic']);
  return new Set([...MCP_SERVERS.map((m) => m.id), 'codefree']);
}

const refuse = (message: string) => new CliError(message, ExitCode.usage, 'bad_manifest');

/** A path inside the home folder: `~/…`, with no `..` step out of it. */
const insideHome = (path: string) => /^~\/./.test(path) && !path.split(/[\\/]/).includes('..');
/** A command on PATH: a bare name, never a path. */
const onPath = (command: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(command);

function providerProblem(data: Record<string, unknown>): string | undefined {
  const base = String(data.base_url);
  if (base.startsWith('http://') && data.local !== true)
    return 'http:// is only for a server on this machine or network: set local: true, or use https://.';
  return undefined;
}

function toolProblem(data: Record<string, unknown>): string | undefined {
  const tool = data as unknown as ToolInfo;
  if (tool.config.kind !== 'manual' && !insideHome(tool.config.path ?? ''))
    return `A tool you add can only write a config file inside your home folder, written as ~/…, not ${tool.config.path}.`;
  if (tool.launch && !onPath(tool.launch.command))
    return `Its launch command must be on PATH (a name like mytool), not a path: ${tool.launch.command}`;
  return undefined;
}

function mcpProblem(data: Record<string, unknown>): string | undefined {
  const m = data as unknown as McpManifest;
  return checkServer({ name: m.id, command: m.command, args: m.args });
}

export interface CheckedManifest {
  kind: ManifestKind;
  id: string;
  name: string;
  data: Record<string, unknown>;
}

/** The manifest, checked; otherwise a usage error that says why not. */
export function checkManifest(value: unknown, catalogIds: readonly string[] = []): CheckedManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw refuse('This file holds no manifest: expected a YAML or JSON object.');
  const data = value as Record<string, unknown>;
  const kind = kindOf(data);
  if (!kind)
    throw refuse(
      "Can't tell what this manifest is: a provider has auth, a tool has config, and an MCP server has command.",
    );
  const { validate, ajv: checker } = validator(kind);
  if (!validate(data))
    throw refuse(
      `Not a valid ${KIND_NAMES[kind]} manifest: ${checker.errorsText(validate.errors, { dataVar: 'manifest' })}.`,
    );
  const id = data.id as string;
  if (takenIds(kind, catalogIds).has(id))
    throw refuse(`${id} is a ${KIND_NAMES[kind]} Codefree already knows. Give yours another id.`);
  const problem =
    kind === 'provider' ? providerProblem(data) : kind === 'tool' ? toolProblem(data) : mcpProblem(data);
  if (problem) throw refuse(problem);
  return { kind, id, name: data.name as string, data };
}

/** Why a stored manifest no longer passes, or undefined if it does (`doctor`, `registry list`). */
export function manifestProblem(data: unknown, catalogIds: readonly string[] = []): string | undefined {
  try {
    checkManifest(data, catalogIds);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export const localManifests = (db: ClientDb) => db.select().from(c.localManifest);

async function ofKind(db: ClientDb, kind: ManifestKind) {
  const rows = await db.select().from(c.localManifest).where(eq(c.localManifest.kind, kind));
  // A manifest that no longer passes its schema (an older CLI let it in) is left out until it's fixed.
  return rows.filter((row) => manifestProblem(row.data) === undefined).map((row) => row.data);
}

interface ProviderManifest {
  id: string;
  name: string;
  protocol: ProviderInfo['protocol'];
  base_url: string;
  base_url_params?: string[];
  local?: boolean;
  auth: { type: string; name?: string; key_url?: string };
  quirks?: string[];
  fim?: ProviderInfo['fim'];
  media_models?: ProviderInfo['mediaModels'];
  data_policy?: { trains_on_inputs?: boolean };
}

/** A provider manifest as the resolver reads it (as registry/scripts/build-directory.mjs builds the registry's). */
export function toProviderInfo(m: ProviderManifest): ProviderInfo {
  const auth: ProviderInfo['auth'] =
    m.auth.type === 'header' || m.auth.type === 'query'
      ? { type: m.auth.type, name: m.auth.name ?? '' }
      : { type: m.auth.type === 'none' ? 'none' : 'bearer' };
  return {
    id: m.id,
    name: m.name,
    protocol: m.protocol,
    baseUrl: m.base_url,
    baseUrlParams: m.base_url_params ?? [],
    local: m.local === true,
    auth,
    ...(m.auth.key_url ? { keyUrl: m.auth.key_url } : {}),
    quirks: m.quirks ?? [],
    ...(m.fim ? { fim: m.fim } : {}),
    ...(m.media_models?.length ? { mediaModels: m.media_models } : {}),
    ...(m.data_policy?.trains_on_inputs !== undefined
      ? { trainsOnInputs: m.data_policy.trains_on_inputs }
      : {}),
    status: LOCAL_STATUS,
  };
}

/** Providers from manifests added on this device. */
export async function localProviders(db: ClientDb): Promise<ProviderInfo[]> {
  return (await ofKind(db, 'provider')).map((m) => toProviderInfo(m as ProviderManifest));
}

/** The registry's tools, then the ones added on this device. */
export async function knownTools(db: ClientDb): Promise<KnownTool[]> {
  const local = (await ofKind(db, 'tool')).map((m) => ({ ...(m as ToolInfo), local: true as const }));
  return [...TOOLS, ...local];
}

/** The registry's MCP servers, then the ones added on this device. */
export async function knownMcpServers(services: Services): Promise<readonly McpManifest[]> {
  if (services.mcpManifests) return services.mcpManifests;
  return [...MCP_SERVERS, ...((await ofKind(await services.db(), 'mcp')) as unknown as McpManifest[])];
}

/** What a local tool's approval covers: the config it writes and the command it runs, exactly as added. */
export async function toolFingerprint(tool: ToolInfo): Promise<string> {
  const text = JSON.stringify([tool.config, tool.launch ?? null]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Before `setup` writes a local tool's config or `launch` runs its command: this device's approval, asked for once
 * and again whenever the manifest changes. Registry tools need none.
 */
export async function approveLocalTool(services: Services, args: ParsedArgs, tool: KnownTool): Promise<void> {
  if (!tool.local) return;
  const db = await services.db();
  const fingerprint = await toolFingerprint(tool);
  const [row] = await db.select().from(c.localToolApproval).where(eq(c.localToolApproval.toolId, tool.id));
  if (row?.fingerprint === fingerprint) return;
  if (!has(args, 'yes')) {
    const lines = [
      row
        ? `${tool.name} is a tool you added on this device, and its manifest changed since you approved it.`
        : `${tool.name} is a tool you added on this device, not one from the registry.`,
    ];
    if (tool.config.kind !== 'manual') lines.push(`  setup writes: ${tool.config.path}`);
    if (tool.launch)
      lines.push(
        `  launch runs:  ${commandLine({ name: tool.id, command: tool.launch.command, args: tool.launch.args ?? [], ...(tool.launch.env ? { env: tool.launch.env } : {}) })}`,
      );
    services.io.err(lines.join('\n'));
    const answer = await ask(services.io, 'Allow it? [y/N] ', 'pass --yes to approve it without asking');
    if (!/^y(es)?$/i.test(answer)) throw new CliError('Not approved.', ExitCode.error, 'declined');
  }
  const approval = { toolId: tool.id, fingerprint, approvedAt: services.clock.now() };
  await db
    .insert(c.localToolApproval)
    .values(approval)
    .onConflictDoUpdate({ target: c.localToolApproval.toolId, set: approval });
}
