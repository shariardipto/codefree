// SPDX-License-Identifier: Apache-2.0
// The catalog pipeline's commands (doc/04-gateway.md, catalog; .github/workflows/catalog.yml). Runs on Bun:
//   build  [--models-dev <file|url>] [--previous <catalog.json>] [--probe]
//          --probe runs the provider probe (a provider that fails is disabled tonight)
//          [--tool-probes <results.json>] [--free-checks <results.json>] --out <dir>
//          the free list comes from registry/free/<provider>.yaml
//   probe-tools --catalog <catalog.json> --out <results.json> [--per-provider 5]
//          the weekly tool-calling probe (ADR-028): keys from CODEFREE_PROBE_KEY_<PROVIDER> (GROQ, GOOGLE_GEMINI…);
//          providers without a key are skipped; the models checked longest ago go first
//   probe-free --catalog <catalog.json> --out <results.json> [--per-provider 10]
//          the nightly free-model probe: one short request per free model, keys as for probe-tools; keyless
//          providers need none; the models checked longest ago go first
//   sign   --in <catalog.json>               key from CATALOG_SIGNING_KEY; writes <file>.sig
//   verify --in <catalog.json>               checks <file>.sig against the built-in keys
//   fetch  --url <catalog url> --out <dir>   downloads and verifies the served catalog (for deploys)
//   keygen --private-out <file> [--add]      a new key pair; the public key goes into src/keys.ts
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthSpec, Protocol } from '@codefree/adapters';
import { parse } from 'yaml';
import type {
  Catalog,
  CatalogProvider,
  FreeCheck,
  FreeRule,
  Liveness,
  ProviderManifest,
  ToolCalling,
} from '../src/index.js';
import {
  buildCatalog,
  CATALOG_PUBLIC_KEYS,
  FreeRuleSchema,
  freeListOf,
  generateSigningKey,
  parseCatalog,
  probeFree,
  probeLiveness,
  probeToolCalling,
  serializeCatalog,
  signCatalog,
  verifyCatalog,
} from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const providersDir = join(here, '../../../registry/providers');
const freeDir = join(here, '../../../registry/free');
const keysFile = join(here, '../src/keys.ts');

const args = process.argv.slice(2);
const command = args[0];
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const flag = (name: string) => args.includes(`--${name}`);
const required = (name: string) => {
  const value = option(name);
  if (!value) fail(`--${name} is required`);
  return value as string;
};
function fail(message: string): never {
  console.error(`catalog: ${message}`);
  process.exit(1);
}

async function readSource(source: string): Promise<string> {
  if (/^https:\/\//.test(source)) {
    const res = await fetch(source, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
    return res.text();
  }
  return readFileSync(source, 'utf8');
}

function manifestFiles(): string[] {
  return readdirSync(providersDir)
    .filter((f) => f.endsWith('.yaml'))
    .sort();
}

/** The free list: registry/free/<provider id>.yaml, each checked against the schema. */
function freeRules(): Record<string, FreeRule> {
  const rules: Record<string, FreeRule> = {};
  for (const file of readdirSync(freeDir).filter((f) => f.endsWith('.yaml'))) {
    const result = FreeRuleSchema.safeParse(parse(readFileSync(join(freeDir, file), 'utf8')));
    if (!result.success)
      fail(`registry/free/${file}: ${result.error.issues.map((i) => i.message).join('; ')}`);
    rules[file.replace(/\.yaml$/, '')] = result.data;
  }
  return rules;
}

const readJson = <T>(file: string | undefined, what: string): T | undefined => {
  if (!file) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    console.error(`catalog: no ${what} at ${file}; keeping the previous ones`);
    return undefined;
  }
};

/** The endpoint and key the probes use, or null for a provider they skip. */
function probeTarget(provider: CatalogProvider) {
  const key = process.env[`CODEFREE_PROBE_KEY_${provider.id.toUpperCase().replace(/-/g, '_')}`];
  const auth = provider.auth;
  if (provider.local || provider.base_url_params?.length) return null;
  if (!['bearer', 'header', 'query', 'none'].includes(auth.type)) return null;
  if (auth.type !== 'none' && !key && !provider.free?.keyless) return null;
  const endpoint = {
    protocol: provider.protocol as Protocol,
    baseUrl: provider.base_url,
    auth: (auth.type === 'header' || auth.type === 'query'
      ? { type: auth.type, name: auth.name ?? '' }
      : { type: auth.type }) as AuthSpec,
  };
  return { endpoint, key };
}

async function build(): Promise<void> {
  const out = required('out');
  const manifests = manifestFiles().map(
    (f) => parse(readFileSync(join(providersDir, f), 'utf8')) as ProviderManifest,
  );

  let modelsDev: unknown;
  const modelsDevSource = option('models-dev');
  if (modelsDevSource) {
    try {
      modelsDev = JSON.parse(await readSource(modelsDevSource));
    } catch (error) {
      console.error(`catalog: models.dev unavailable (${String(error)}); keeping the previous model lists`);
    }
  }
  let previous: Catalog | null = null;
  const previousFile = option('previous');
  if (previousFile) {
    try {
      previous = parseCatalog(readFileSync(previousFile, 'utf8'));
    } catch {
      previous = null; // first run: no release yet
    }
  }

  const liveness: Record<string, Liveness> = {};
  if (flag('probe')) {
    const today = new Date().toISOString().slice(0, 10);
    // Eight at a time: about 200 providers, each with a 15 s limit and one retry, fit well inside the job.
    for (let i = 0; i < manifests.length; i += 8) {
      await Promise.all(
        manifests.slice(i, i + 8).map(async (m) => {
          const embeddingsOnly = (m.embedding_models?.length ?? 0) > 0 && m.discovery.type === 'none';
          const result = await probeLiveness({ ...m, embeddingsOnly }, fetch, { today });
          if (result) liveness[m.id] = result;
        }),
      );
    }
    const failing = Object.entries(liveness).filter(([, r]) => !r.ok);
    console.error(
      `catalog: provider probe: ${Object.keys(liveness).length - failing.length} pass, ${failing.length} disabled`,
    );
    for (const [id, r] of failing) console.error(`  disabled ${id}: ${r.detail}`);
  }

  const toolProbes = readJson<Record<string, Record<string, ToolCalling>>>(
    option('tool-probes'),
    'tool-calling results',
  );
  const freeChecks = readJson<Record<string, Record<string, FreeCheck>>>(
    option('free-checks'),
    'free-model checks',
  );

  const catalog = buildCatalog({
    manifests,
    modelsDev,
    previous,
    liveness,
    ...(toolProbes ? { toolProbes } : {}),
    freeRules: freeRules(),
    ...(freeChecks ? { freeChecks } : {}),
    generatedAt: new Date().toISOString(),
  });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'catalog.json'), serializeCatalog(catalog));
  // The server's free list (ADR-047): what listing a provider's models with a user's key needs, and nothing else.
  writeFileSync(join(out, 'free.json'), JSON.stringify(freeListOf(catalog)));
  const models = catalog.providers.reduce((n, p) => n + p.models.length, 0);
  console.error(
    `catalog: ${catalog.providers.length} providers, ${models} models → ${join(out, 'catalog.json')}`,
  );
}

async function sign(): Promise<void> {
  const file = required('in');
  const key = process.env.CATALOG_SIGNING_KEY;
  if (!key) fail('CATALOG_SIGNING_KEY is not set');
  const body = readFileSync(file, 'utf8');
  const signature = await signCatalog(body, key);
  if (!(await verifyCatalog(body, signature, CATALOG_PUBLIC_KEYS)))
    fail("the signing key doesn't match a key in src/keys.ts, so clients would reject this catalog");
  writeFileSync(`${file}.sig`, signature);
  console.error(`catalog: signed ${file}`);
}

async function verify(): Promise<void> {
  const file = required('in');
  const ok = await verifyCatalog(
    readFileSync(file, 'utf8'),
    readFileSync(`${file}.sig`, 'utf8'),
    CATALOG_PUBLIC_KEYS,
  );
  if (!ok) fail(`${file}: bad signature`);
  console.error(`catalog: ${file} verifies`);
}

async function fetchServed(): Promise<void> {
  const url = required('url');
  const out = required('out');
  const body = await readSource(url);
  const signature = (await readSource(`${url}.sig`)).trim();
  if (!(await verifyCatalog(body, signature, CATALOG_PUBLIC_KEYS)) || !parseCatalog(body))
    fail(`${url}: bad signature or format`);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'catalog.json'), body);
  writeFileSync(join(out, 'catalog.json.sig'), signature);
  console.error(`catalog: fetched ${url} → ${out}`);
}

async function keygen(): Promise<void> {
  const privateOut = required('private-out');
  const { publicKey, privateKey } = await generateSigningKey();
  writeFileSync(privateOut, privateKey, { mode: 0o600 });
  try {
    chmodSync(privateOut, 0o600);
  } catch {
    // Windows: no POSIX modes.
  }
  const keys = flag('add') ? [...CATALOG_PUBLIC_KEYS, publicKey] : [publicKey];
  const text = readFileSync(keysFile, 'utf8').replace(
    /export const CATALOG_PUBLIC_KEYS: readonly string\[\] = \[[^\]]*\];/,
    `export const CATALOG_PUBLIC_KEYS: readonly string[] = [${keys.map((k) => `'${k}'`).join(', ')}];`,
  );
  writeFileSync(keysFile, text);
  console.error(
    `catalog: public key ${publicKey} written to src/keys.ts; private key written to ${privateOut}`,
  );
  console.error('Store the private key as the CATALOG_SIGNING_KEY Actions secret, then delete the file.');
}

/** The weekly tool-calling probe: one request per model, a few models per provider, inside free tiers. */
async function probeTools(): Promise<void> {
  const catalog = parseCatalog(readFileSync(required('catalog'), 'utf8'));
  if (!catalog) fail('--catalog is not a valid catalog');
  const out = required('out');
  const perProvider = Number(option('per-provider') ?? 5);
  const today = new Date().toISOString().slice(0, 10);
  const results: Record<string, Record<string, ToolCalling>> = {};
  for (const provider of catalog.providers) {
    const target = probeTarget(provider);
    if (!target || (provider.auth.type !== 'none' && !target.key)) continue;
    const { endpoint, key } = target;
    const models = provider.models
      .filter((m) => m.tools && !m.embedding)
      .sort((a, b) => (a.tool_calling?.checked ?? '').localeCompare(b.tool_calling?.checked ?? ''))
      .slice(0, perProvider);
    for (const model of models) {
      const { result, detail } = await probeToolCalling(endpoint, model.id, {
        ...(key ? { apiKey: key } : {}),
        today,
      });
      console.error(`tool probe ${provider.id}/${model.id}: ${result?.status ?? 'no result'} (${detail})`);
      if (result) results[provider.id] = { ...results[provider.id], [model.id]: result };
      await new Promise((resolve) => setTimeout(resolve, 3_000)); // well inside free-tier rate limits
    }
  }
  writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  const count = Object.values(results).reduce((n, r) => n + Object.keys(r).length, 0);
  console.error(`catalog: ${count} tool-calling results → ${out}`);
}

/** The nightly free-model probe: a "needs a paid plan" answer hides a model until a later probe says ok. */
async function probeFreeModels(): Promise<void> {
  const catalog = parseCatalog(readFileSync(required('catalog'), 'utf8'));
  if (!catalog) fail('--catalog is not a valid catalog');
  const out = required('out');
  const perProvider = Number(option('per-provider') ?? 10);
  const today = new Date().toISOString().slice(0, 10);
  const results: Record<string, Record<string, FreeCheck>> = {};
  for (const provider of catalog.providers) {
    const target = provider.free ? probeTarget(provider) : null;
    if (!target) continue;
    const models = provider.models
      .filter((m) => (m.free || m.free_check?.status === 'paid') && !m.embedding && !m.media)
      .sort((a, b) => (a.free_check?.checked ?? '').localeCompare(b.free_check?.checked ?? ''))
      .slice(0, perProvider);
    for (const model of models) {
      const { result, detail } = await probeFree(target.endpoint, model.id, {
        ...(target.key ? { apiKey: target.key } : {}),
        today,
      });
      console.error(`free probe ${provider.id}/${model.id}: ${result?.status ?? 'no result'} (${detail})`);
      if (result) results[provider.id] = { ...results[provider.id], [model.id]: result };
      await new Promise((resolve) => setTimeout(resolve, 3_000)); // well inside free-plan rate limits
    }
  }
  writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  const count = Object.values(results).reduce((n, r) => n + Object.keys(r).length, 0);
  console.error(`catalog: ${count} free-model checks → ${out}`);
}

const commands: Record<string, () => Promise<void>> = {
  build,
  sign,
  verify,
  fetch: fetchServed,
  keygen,
  'probe-tools': probeTools,
  'probe-free': probeFreeModels,
};
const run = command ? commands[command] : undefined;
if (!run)
  fail(
    'usage: catalog build|sign|verify|fetch|keygen|probe-tools|probe-free (see the header of scripts/catalog.ts)',
  );
await run();
