// SPDX-License-Identifier: Apache-2.0
// The catalog pipeline's commands (doc/04-gateway.md, catalog; .github/workflows/catalog.yml). Runs on Bun:
//   build  [--models-dev <file|url>] [--previous <catalog.json>] [--probe] [--write-manifests] --out <dir>
//   sign   --in <catalog.json>               key from CATALOG_SIGNING_KEY; writes <file>.sig
//   verify --in <catalog.json>               checks <file>.sig against the built-in keys
//   fetch  --url <catalog url> --out <dir>   downloads and verifies the served catalog (for deploys)
//   keygen --private-out <file> [--add]      a new key pair; the public key goes into src/keys.ts
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_API_URL } from '@codefree/shared';
import { isMap, parse, parseDocument } from 'yaml';
import type { BrowserSupport, Catalog, ProviderManifest } from '../src/index.js';
import {
  buildCatalog,
  CATALOG_PUBLIC_KEYS,
  generateSigningKey,
  parseCatalog,
  probeCors,
  serializeCatalog,
  signCatalog,
  verifyCatalog,
} from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const providersDir = join(here, '../../../registry/providers');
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

  const probes: Record<string, BrowserSupport> = {};
  if (flag('probe')) {
    const today = new Date().toISOString().slice(0, 10);
    for (const m of manifests) {
      const result = await probeCors(m, fetch, { origin: DEFAULT_API_URL, today });
      if (result) probes[m.id] = result;
      console.error(`probe ${m.id}: ${result ? (result.cors ? 'cors' : 'no cors') : 'skipped'}`);
    }
    if (flag('write-manifests')) writeProbes(probes);
  }

  const catalog = buildCatalog({
    manifests,
    modelsDev,
    previous,
    probes,
    generatedAt: new Date().toISOString(),
  });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'catalog.json'), serializeCatalog(catalog));
  const models = catalog.providers.reduce((n, p) => n + p.models.length, 0);
  console.error(
    `catalog: ${catalog.providers.length} providers, ${models} models → ${join(out, 'catalog.json')}`,
  );
}

/** Records probe results in the manifests' `browser` field (15-open-questions.md, Q6), keeping comments. */
function writeProbes(probes: Record<string, BrowserSupport>): void {
  for (const file of manifestFiles()) {
    const path = join(providersDir, file);
    const doc = parseDocument(readFileSync(path, 'utf8'));
    const id = doc.get('id');
    const result = typeof id === 'string' ? probes[id] : undefined;
    if (!result || !isMap(doc.contents)) continue;
    const current = doc.get('browser', true) as { toJSON?: () => unknown } | undefined;
    const before = JSON.stringify(current?.toJSON?.() ?? null);
    const after = { cors: result.cors, extra_headers: result.extra_headers ?? {}, verified: result.verified };
    // Only a changed answer is written; a new date alone isn't worth a commit.
    const was = before === 'null' ? null : (JSON.parse(before) as Record<string, unknown>);
    if (
      was &&
      was.cors === after.cors &&
      JSON.stringify(was.extra_headers ?? {}) === JSON.stringify(after.extra_headers)
    )
      continue;
    const node = doc.createNode(after, { flow: true });
    if (doc.has('browser')) doc.set('browser', node);
    else {
      const items = doc.contents.items;
      const at = items.findIndex((pair) => String((pair.key as { value?: unknown })?.value) === 'quirks');
      doc.set('browser', node);
      if (at >= 0) items.splice(at, 0, items.pop() as (typeof items)[number]); // keep it before quirks
    }
    writeFileSync(path, doc.toString());
  }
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

const commands: Record<string, () => Promise<void>> = { build, sign, verify, fetch: fetchServed, keygen };
const run = command ? commands[command] : undefined;
if (!run) fail('usage: catalog build|sign|verify|fetch|keygen (see the header of scripts/catalog.ts)');
await run();
