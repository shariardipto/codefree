// SPDX-License-Identifier: Apache-2.0
// The community registry site (doc/07-clients.md, registry site; ADR-038): a static page for every provider, tool
// and MCP server in registry/, with each provider's nightly probe result from the signed catalog. The web build
// writes it into dist/registry/ (vite.config.ts), so the Worker serves it as static files and never runs for it.
// Pure: no Node APIs, so the build and the tests share it. Every value is escaped; the pages carry no inline script
// or style, so the web CSP (Trusted Types included) applies unchanged.

/** A provider manifest (registry/schema/provider.schema.json), as much of it as the site shows. */
export interface SiteProvider {
  id: string;
  name: string;
  protocol: string;
  base_url: string;
  local?: boolean;
  auth: { type: string; name?: string; key_url?: string };
  free_tier?: { rpm?: number; rpd?: number; tpm?: number; tpd?: number; verified?: string };
  data_policy?: { trains_on_inputs?: boolean; retention_days?: number; source?: string };
  terms_url?: string;
  browser?: { cors: boolean; verified?: string };
  status?: string;
}

/** A tool manifest (registry/schema/tool.schema.json). */
export interface SiteTool {
  id: string;
  name: string;
  protocol: string;
  config: {
    kind: string;
    path?: string;
    set?: Record<string, string>;
    tables?: Record<string, unknown>;
    list?: { path: string; match: Record<string, string>; item: Record<string, string> };
    fields?: Record<string, string>;
  };
  launch?: { command: string; args?: string[]; env?: Record<string, string> };
}

/** An MCP server manifest (registry/schema/mcp.schema.json). */
export interface SiteMcp {
  id: string;
  name: string;
  description: string;
  homepage: string;
  license: string;
  command: string;
  args: string[];
  user_args?: { description: string; required?: boolean };
  env?: Array<{ name: string; description: string; required?: boolean; secret?: boolean }>;
}

/** What the site reads from the signed catalog (packages/catalog). */
export interface SiteCatalog {
  generated_at: string;
  providers: Array<{
    id: string;
    probe?: { ok: boolean; checked: string; detail?: string; since?: string };
    browser?: { cors: boolean; verified?: string };
    models: Array<{ id: string }>;
  }>;
}

export interface SiteInput {
  providers: readonly SiteProvider[];
  tools: readonly SiteTool[];
  mcp: readonly SiteMcp[];
  /** null when no signed catalog was published yet: pages say the probe hasn't run. */
  catalog: SiteCatalog | null;
  /** The repository, for "change this entry" links: https://github.com/<owner>/codefree. */
  repoUrl: string;
}

/** Where the site lives in the web build, and its address on the Worker. */
export const SITE_DIR = 'registry';
const ROOT = `/${SITE_DIR}/`;

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** Text or an attribute value, escaped for HTML. */
export const esc = (value: unknown): string =>
  String(value).replace(/[&<>"']/g, (ch) => ESCAPES[ch] as string);

const byName = <T extends { name: string }>(list: readonly T[]) =>
  [...list].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
const day = (iso: string) => iso.slice(0, 10);
const code = (text: string) => `<code>${esc(text)}</code>`;
const block = (text: string) => `<pre><code>${esc(text)}</code></pre>`;
const link = (href: string, text: string) => `<a href="${esc(href)}">${esc(text)}</a>`;

const KINDS = {
  providers: { folder: 'providers', title: 'Providers', one: 'provider' },
  tools: { folder: 'tools', title: 'Tools', one: 'tool' },
  mcp: { folder: 'mcp', title: 'MCP servers', one: 'MCP server' },
} as const;
type Kind = keyof typeof KINDS;

const pageUrl = (kind: Kind, id: string) => `${ROOT}${KINDS[kind].folder}/${encodeURIComponent(id)}/`;
const pageFile = (kind: Kind, id: string) => `${SITE_DIR}/${KINDS[kind].folder}/${id}/index.html`;

function page(title: string, description: string, body: string, input: SiteInput): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="icon" href="/favicon.svg">
<link rel="stylesheet" href="${ROOT}site.css">
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="top">
<a class="brand" href="${ROOT}">Codefree registry</a>
<nav aria-label="Registry">
<a href="${ROOT}#providers">Providers</a>
<a href="${ROOT}#tools">Tools</a>
<a href="${ROOT}#mcp">MCP servers</a>
<a href="/">Open Codefree</a>
</nav>
</header>
<main id="main">
${body}
</main>
<footer class="bottom">
<p>The registry is data anyone may use (CC0). Codefree's apps read it to connect your own keys to these providers and tools; your keys and prompts never pass through Codefree. ${link(`${input.repoUrl}/tree/main/registry`, 'The registry on GitHub')}.</p>
</footer>
</body>
</html>
`;
}

/** The nightly probe's word on a provider, as a short label and a sentence. */
function probeState(p: SiteProvider, input: SiteInput): { label: string; tone: string; text: string } {
  if (p.local)
    return {
      label: 'On your computer',
      tone: 'muted',
      text: 'Runs on your computer, so the probe never checks it.',
    };
  if (p.base_url.includes('{'))
    return {
      label: 'Your own address',
      tone: 'muted',
      text: 'Its address is yours to fill in, so the probe never checks it.',
    };
  if (!input.catalog)
    return { label: 'Not probed yet', tone: 'muted', text: "The nightly probe hasn't run yet." };
  const probe = input.catalog.providers.find((c) => c.id === p.id)?.probe;
  if (!probe)
    return { label: 'Not probed yet', tone: 'muted', text: "The nightly probe hasn't checked it yet." };
  if (probe.ok)
    return { label: 'Working', tone: 'ok', text: `The nightly probe reached it on ${day(probe.checked)}.` };
  return {
    label: 'Disabled',
    tone: 'bad',
    text: `The nightly probe has failed since ${day(probe.since ?? probe.checked)}${probe.detail ? ` (${probe.detail})` : ''}. Codefree's apps skip it until it passes again.`,
  };
}

/** Whether a web page may call it directly: the catalog's word first (the nightly CORS probe), then the manifest's. */
const browserOf = (p: SiteProvider, input: SiteInput) =>
  input.catalog?.providers.find((c) => c.id === p.id)?.browser ?? p.browser;

function providerPage(p: SiteProvider, input: SiteInput): string {
  const state = probeState(p, input);
  const browser = browserOf(p, input);
  const models = input.catalog?.providers.find((c) => c.id === p.id)?.models ?? [];
  const rows: Array<[string, string]> = [
    ['Status', `<span class="tag ${state.tone}">${esc(state.label)}</span> ${esc(state.text)}`],
    ['API address', code(p.base_url)],
    ['Protocol', esc(p.protocol)],
    [
      'Key',
      p.auth.type === 'none'
        ? 'None needed.'
        : p.auth.key_url
          ? link(p.auth.key_url, `Get a key from ${p.name}`)
          : 'A key from the provider.',
    ],
  ];
  const free = p.free_tier;
  if (free) {
    const limits = (
      [
        ['rpm', 'requests a minute'],
        ['rpd', 'requests a day'],
        ['tpm', 'tokens a minute'],
        ['tpd', 'tokens a day'],
      ] as const
    ).flatMap(([k, words]) => {
      const value = free[k];
      return value === undefined ? [] : [`${value.toLocaleString('en')} ${words}`];
    });
    rows.push([
      'Free tier',
      `${esc(limits.join(', ') || 'Yes')}${free.verified ? ` (checked ${esc(free.verified)})` : ''}`,
    ]);
  }
  rows.push([
    'In the browser',
    browser
      ? browser.cors
        ? 'The web Playground can call it directly.'
        : 'Not directly: use it through the CLI’s gateway.'
      : 'Not checked yet.',
  ]);
  if (p.data_policy?.trains_on_inputs !== undefined)
    rows.push([
      'Your data',
      `${p.data_policy.trains_on_inputs ? 'May train on what you send.' : 'Doesn’t train on what you send.'}${p.data_policy.source ? ` ${link(p.data_policy.source, 'Source')}` : ''}`,
    ]);
  if (p.terms_url) rows.push(['Terms', link(p.terms_url, `${p.name}’s terms`)]);
  const modelList =
    models.length > 0
      ? `<h2>Models (${models.length})</h2>\n<ul class="models">${models.map((m) => `<li>${code(m.id)}</li>`).join('')}</ul>`
      : '';
  const body = `<h1>${esc(p.name)}</h1>
<p class="lead">A ${p.local ? 'local server' : 'provider'} Codefree can connect with your own key. Id: ${code(p.id)}.</p>
${facts(rows)}
<h2>Use it</h2>
<p>From the terminal:</p>
${block(`codefree providers add ${p.id}`)}
<p>Or in the web app: ${link('/providers', 'Providers')}, then ${esc(p.name)}.</p>
${modelList}
${changeLinks('providers', p.id, input)}`;
  return page(
    `${p.name} · Codefree registry`,
    `${p.name} in the Codefree registry: ${state.text}`,
    body,
    input,
  );
}

const PLACEHOLDERS = `<p class="note">${code('{base_url}')} is your local gateway’s address, ${code('{token}')} a token only this tool gets, and ${code('{model}')} the profile it uses (codefree/&lt;profile&gt;).</p>`;

function toolPage(t: SiteTool, input: SiteInput): string {
  const c = t.config;
  const parts: string[] = [];
  if (c.kind === 'manual') {
    parts.push(
      `<p>${code(`codefree setup ${t.id}`)} writes nothing: it prints these for ${esc(t.name)}’s settings.</p>`,
    );
    parts.push(pairs(c.fields ?? {}));
  } else {
    parts.push(`<p>${code(`codefree setup ${t.id}`)} backs up and changes ${code(c.path ?? '')}:</p>`);
    if (c.set && Object.keys(c.set).length) parts.push(pairs(c.set));
    for (const [table, values] of Object.entries(c.tables ?? {}))
      parts.push(`<p>The table ${code(table)}:</p>${pairs(flat(values))}`);
    if (c.list)
      parts.push(
        `<p>An entry in ${code(c.list.path)}, found by ${Object.keys(c.list.match).map(code).join(', ')}:</p>${pairs(c.list.item)}`,
      );
  }
  if (t.launch) {
    const line = [t.launch.command, ...(t.launch.args ?? [])].join(' ');
    parts.push(
      `<p>${code(`codefree launch ${t.id}`)} writes nothing: it runs ${code(line)} with a 12-hour token in its environment${t.launch.env ? `: ${Object.keys(t.launch.env).map(code).join(', ')}` : ''}.</p>`,
    );
  }
  const body = `<h1>${esc(t.name)}</h1>
<p class="lead">A tool Codefree can point at your local gateway. Id: ${code(t.id)}.</p>
<h2>Use it</h2>
${block(`codefree setup ${t.id}${t.launch ? `\ncodefree launch ${t.id}` : ''}`)}
<h2>What it changes</h2>
${parts.join('\n')}
${PLACEHOLDERS}
${changeLinks('tools', t.id, input)}`;
  return page(`${t.name} · Codefree registry`, `Point ${t.name} at Codefree's local gateway.`, body, input);
}

function mcpPage(m: SiteMcp, input: SiteInput): string {
  const required = (m.env ?? []).filter((e) => e.required);
  const use = [
    `codefree mcp add ${m.id} --from ${m.id}`,
    ...required.map((e) => `--env ${e.name}=…`),
    ...(m.user_args?.required ? ['-- …'] : []),
  ].join(' ');
  const env = (m.env ?? []).length
    ? `<h2>Settings it reads</h2>\n<ul>${(m.env ?? [])
        .map(
          (e) =>
            `<li>${code(e.name)}: ${esc(e.description)} ${e.required ? '<strong>Required.</strong>' : 'Optional.'}${e.secret ? ' Kept like a key.' : ''}</li>`,
        )
        .join('')}</ul>`
    : '';
  const body = `<h1>${esc(m.name)}</h1>
<p class="lead">${esc(m.description)}</p>
${facts([
  ['Runs', code([m.command, ...m.args].join(' '))],
  ['Source', link(m.homepage, m.homepage.replace(/^https:\/\//, ''))],
  ['License', esc(m.license)],
  ['Id', code(m.id)],
])}
<h2>Use it</h2>
${block(use)}
${m.user_args ? `<p>${m.user_args.required ? 'It needs' : 'You may add'} more after ${code('--')}: ${esc(m.user_args.description)}</p>` : ''}
<p>Its tools then show up on your local gateway’s ${code('/mcp')} as ${code(`${m.id}.<tool>`)}. Each of your computers approves the exact command before it runs there.</p>
${env}
${changeLinks('mcp', m.id, input)}`;
  return page(`${m.name} · Codefree registry`, m.description, body, input);
}

function facts(rows: ReadonlyArray<[string, string]>): string {
  return `<dl class="facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
}
function pairs(values: Record<string, string>): string {
  return `<dl class="pairs">${Object.entries(values)
    .map(([k, v]) => `<dt>${code(k)}</dt><dd>${code(v)}</dd>`)
    .join('')}</dl>`;
}
function flat(values: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((values ?? {}) as Record<string, unknown>))
    out[k] = typeof v === 'string' ? v : JSON.stringify(v);
  return out;
}

function changeLinks(kind: Kind, id: string, input: SiteInput): string {
  return `<h2>Change this entry</h2>
<p>${link(`${input.repoUrl}/blob/main/registry/${KINDS[kind].folder}/${id}.yaml`, 'Its manifest on GitHub')}: propose a fix in a pull request, or ${link(`${input.repoUrl}/issues/new?template=broken-entry.yml&entry=${encodeURIComponent(id)}`, 'report a problem')}.</p>`;
}

function indexPage(input: SiteInput): string {
  const providers = byName(input.providers);
  const tools = byName(input.tools);
  const mcp = byName(input.mcp);
  const working = providers.filter((p) => probeState(p, input).tone === 'ok').length;
  const entry = (kind: Kind, id: string, name: string, extra: string, search: string) =>
    `<li data-search="${esc(`${id} ${name} ${search}`.toLowerCase())}">${link(pageUrl(kind, id), name)} <span class="muted">${esc(extra)}</span></li>`;
  const section = (kind: Kind, items: string[], intro: string) =>
    `<section id="${kind}" aria-labelledby="${kind}-title">
<h2 id="${kind}-title">${KINDS[kind].title} (${items.length})</h2>
<p>${intro}</p>
<ul class="entries">${items.join('')}</ul>
</section>`;
  const body = `<h1>Codefree registry</h1>
<p class="lead">Every provider, tool and MCP server Codefree knows: what it needs, what Codefree does with it, and whether it works today.</p>
<p>${
    input.catalog
      ? `${working} of ${providers.length} providers passed the nightly probe in the catalog of ${esc(day(input.catalog.generated_at))}.`
      : 'Probe results appear once the signed catalog is published.'
  }</p>
<form id="filter" class="filter" role="search" hidden>
<label for="filter-text">Filter the registry</label>
<input id="filter-text" type="search" autocomplete="off" spellcheck="false">
<p id="filter-count" class="muted" role="status" aria-live="polite"></p>
</form>
${section(
  'providers',
  providers.map((p) => {
    const state = probeState(p, input);
    return entry('providers', p.id, p.name, `${p.id} · ${state.label}`, `${p.protocol} ${state.label}`);
  }),
  'APIs you connect with your own key. Requests go from your device straight to them.',
)}
${section(
  'tools',
  tools.map((t) => entry('tools', t.id, t.name, t.id, t.protocol)),
  'Coding tools and editors that use your local gateway after <code>codefree setup</code>.',
)}
${section(
  'mcp',
  mcp.map((m) => entry('mcp', m.id, m.name, m.description, m.description)),
  'MCP servers your local gateway can run for MCP clients, after each computer approves them.',
)}
<h2>Add to the registry</h2>
<p>Entries are YAML files in ${link(`${input.repoUrl}/tree/main/registry`, 'the repository')}. ${link(`${input.repoUrl}/issues/new/choose`, 'Suggest one')}, or send a pull request: ${link(`${input.repoUrl}/blob/main/registry/CONTRIBUTING.md`, 'how to write a manifest')}. To use one before it's listed, add its file on your computer: ${code('codefree registry add <file>')}.</p>
<script src="${ROOT}filter.js" defer></script>`;
  return page(
    'Codefree registry',
    'Every provider, tool and MCP server Codefree knows, with each provider’s nightly probe result.',
    body,
    input,
  );
}

const CSS = `/* SPDX-License-Identifier: Apache-2.0 */
:root { color-scheme: light dark; --fg: #1a1a1a; --bg: #ffffff; --muted: #4d4d4d; --line: #d0d0d0; --link: #0b57d0; --ok: #146c2e; --bad: #b3261e; --code: #f2f2f2; }
@media (prefers-color-scheme: dark) { :root { --fg: #e8e8e8; --bg: #121212; --muted: #b8b8b8; --line: #3a3a3a; --link: #8ab4f8; --ok: #7ad38f; --bad: #f2a29b; --code: #1f1f1f; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; font: 16px/1.55 system-ui, sans-serif; color: var(--fg); background: var(--bg); }
a { color: var(--link); }
a:focus-visible, input:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }
.skip { position: absolute; left: -9999px; }
.skip:focus { left: 1rem; top: 1rem; background: var(--bg); padding: .5rem; }
.top, main, .bottom { max-width: 60rem; margin: 0 auto; padding: 1rem; }
.top { display: flex; flex-wrap: wrap; gap: 1rem; align-items: baseline; justify-content: space-between; border-bottom: 1px solid var(--line); }
.top nav { display: flex; flex-wrap: wrap; gap: 1rem; }
.brand { font-weight: 700; text-decoration: none; }
.bottom { border-top: 1px solid var(--line); color: var(--muted); font-size: .9rem; }
.lead { font-size: 1.1rem; }
.muted { color: var(--muted); }
.note { color: var(--muted); font-size: .9rem; }
.tag { font-weight: 600; }
.tag.ok { color: var(--ok); } .tag.bad { color: var(--bad); } .tag.muted { color: var(--muted); }
code { font-family: ui-monospace, monospace; background: var(--code); padding: 0 .25rem; border-radius: 3px; overflow-wrap: anywhere; }
pre { background: var(--code); padding: .75rem; overflow-x: auto; border-radius: 4px; }
pre code { padding: 0; }
.facts, .pairs { display: grid; grid-template-columns: max-content 1fr; gap: .4rem 1rem; }
.facts dt { font-weight: 600; } .facts dd, .pairs dd { margin: 0; }
.entries { list-style: none; padding: 0; columns: 18rem; }
.entries li { break-inside: avoid; padding: .2rem 0; }
.models { columns: 16rem; }
.filter { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; }
.filter input { font: inherit; padding: .35rem .5rem; min-width: 16rem; color: var(--fg); background: var(--bg); border: 1px solid var(--muted); border-radius: 4px; }
`;

/** Filters the index as the user types. It only shows and hides items and sets text: no HTML is built. */
const FILTER_JS = `// SPDX-License-Identifier: Apache-2.0
// The registry index's filter (apps/web/src/registry-site.ts). Without it, the whole list shows.
const form = document.getElementById('filter');
const input = document.getElementById('filter-text');
const count = document.getElementById('filter-count');
const items = Array.from(document.querySelectorAll('[data-search]'));
if (form && input && count) {
  form.hidden = false;
  form.addEventListener('submit', (event) => event.preventDefault());
  input.addEventListener('input', () => {
    const words = input.value.toLowerCase().split(/\\s+/).filter(Boolean);
    let shown = 0;
    for (const item of items) {
      const hit = words.every((word) => item.dataset.search.includes(word));
      item.hidden = !hit;
      if (hit) shown += 1;
    }
    count.textContent = words.length ? shown + ' of ' + items.length + ' shown' : '';
  });
}
`;

/** Every file of the site, by its path in the web build. */
export function buildRegistrySite(input: SiteInput): Map<string, string> {
  const files = new Map<string, string>();
  files.set(`${SITE_DIR}/index.html`, indexPage(input));
  files.set(`${SITE_DIR}/site.css`, CSS);
  files.set(`${SITE_DIR}/filter.js`, FILTER_JS);
  for (const p of input.providers) files.set(pageFile('providers', p.id), providerPage(p, input));
  for (const t of input.tools) files.set(pageFile('tools', t.id), toolPage(t, input));
  for (const m of input.mcp) files.set(pageFile('mcp', m.id), mcpPage(m, input));
  return files;
}
