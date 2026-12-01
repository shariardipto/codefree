// SPDX-License-Identifier: Apache-2.0
// The website's public pages (ADR-040; doc/07-clients.md, website): the landing page, downloads, and a setup page per
// client. Static HTML the web build writes into dist (vite.config.ts), so the Worker never runs for them. Pure: no
// Node APIs, so the build and the tests share it. No inline script or style: the web CSP applies unchanged. The
// signed-in dashboard is the app (app.html), reached through Sign in.

export interface SiteOptions {
  /** The repository (https://github.com/<owner>/codefree): releases, the registry, the source. */
  repoUrl: string;
}

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (value: string): string => value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] as string);
const code = (text: string) => `<code>${esc(text)}</code>`;
const block = (text: string) => `<pre><code>${esc(text)}</code></pre>`;

/** A client someone can set up, with its page. */
interface Client {
  slug: string;
  name: string;
  /** One line on the landing page. */
  blurb: string;
  body: (o: SiteOptions) => string;
}

const CLI_INSTALL = (o: SiteOptions) => `<h2>Install</h2>
<p>Pick one:</p>
${block('npm install -g @codefree/cli')}
${block(`curl -fsSL ${o.repoUrl}/releases/latest/download/install.sh | sh`)}
${block(`irm ${o.repoUrl}/releases/latest/download/install.ps1 | iex`)}
<p>Or with a package manager: ${code('brew install shariardipto/codefree/codefree')}, ${code('winget install Codefree.Codefree')}, or Scoop (${code('scoop bucket add codefree https://github.com/shariardipto/scoop-codefree')}, then ${code('scoop install codefree')}). The scripts check each download against the release's checksums.</p>`;

const START = `<h2>Start</h2>
${block('codefree login\ncodefree providers add groq\ncodefree models use llama-3.3-70b\ncodefree chat "hello"')}
<p>${code('login')} opens your browser once. Without an account, everything stays on this computer.</p>`;

const CLIENTS: readonly Client[] = [
  {
    slug: 'desktop',
    name: 'Desktop app',
    blurb: 'Your providers, models and usage in one window, a chat, and the local gateway in the tray.',
    body: (
      o,
    ) => `<p>The desktop app shows your providers, keys, models and usage, has a chat that talks to providers from your computer, and keeps the local gateway running in the tray for your other tools.</p>
<h2>Install</h2>
<p>Download the installer for your system from the <a href="${esc(o.repoUrl)}/releases/latest">latest release</a>: ${code('codefree-desktop-…-windows-x64.exe')} for Windows, a ${code('.dmg')} for macOS, or an ${code('.AppImage')} for Linux. It brings its own copy of the CLI.</p>
<h2>Start</h2>
<p>Open it, sign in, pick a provider, paste your key, and pick a model.</p>`,
  },
  {
    slug: 'cli',
    name: 'CLI and terminal',
    blurb: 'Sign in, connect providers and chat from the terminal; it also runs the local gateway.',
    body: (
      o,
    ) => `<p>The ${code('codefree')} command signs in, connects providers, picks models, chats, and runs the local gateway that your tools talk to on ${code('http://127.0.0.1:4141')}.</p>
${CLI_INSTALL(o)}
${START}`,
  },
  {
    slug: 'vscode',
    name: 'VS Code',
    blurb: 'A coding agent in your editor, with your own keys.',
    body: () => `<p>The extension adds a coding agent to VS Code. It uses the providers and models you set up, through the CLI on your computer.</p>
<h2>Install</h2>
<p>Install <strong>Codefree</strong> from the <a href="https://marketplace.visualstudio.com/items?itemName=codefree.codefree">Visual Studio Marketplace</a> or <a href="https://open-vsx.org/extension/codefree/codefree">Open VSX</a>. It installs the CLI for you if it isn't there.</p>
<h2>Start</h2>
<p>Open the Codefree view, sign in, and ask.</p>`,
  },
  {
    slug: 'agents',
    name: 'Coding agents',
    blurb: 'Claude Code, Codex, Cline, Continue, Aider and any OpenAI-compatible tool.',
    body: () => `<p>${code('codefree setup')} points a tool at the local gateway with a token only that tool gets, and backs up its settings first. Your keys stay with Codefree.</p>
${block('codefree setup claude-code\ncodefree setup codex\ncodefree setup generic')}
<p>${code('generic')} prints a base URL and a key for any other OpenAI-compatible tool. ${code('codefree launch <tool>')} runs a tool with a short-lived token instead, and writes nothing. See every tool in the <a href="/registry/#tools">registry</a>.</p>
<p>You need the <a href="/setup/cli/">CLI</a> for this; it works without an account too.</p>`,
  },
  {
    slug: 'mcp',
    name: 'MCP',
    blurb: 'Your MCP servers, and Codefree’s own tools, behind one local endpoint.',
    body: () => `<p>The local gateway serves MCP on ${code('http://127.0.0.1:4141/mcp')}: Codefree's own tools (your profiles, models and usage) and the MCP servers you add. Each computer approves a server's command before it runs there.</p>
${block('codefree mcp add files --from filesystem -- {home}/projects\ncodefree mcp token')}
<p>${code('mcp token')} prints the endpoint and a token for your MCP client. Find servers in the <a href="/registry/#mcp">registry</a>.</p>`,
  },
  {
    slug: 'editors',
    name: 'Zed and JetBrains',
    blurb: 'Use the Codefree agent in editors that speak the Agent Client Protocol.',
    body: () => `<p>${code('codefree acp')} speaks the Agent Client Protocol, so editors that support it can run the Codefree agent.</p>
<h2>Set it up</h2>
<p>Add a custom agent in the editor's agent settings with the command ${code('codefree')} and the argument ${code('acp')}. In Zed, that's an entry under ${code('agent_servers')} in your settings.</p>
<p>You need the <a href="/setup/cli/">CLI</a>, signed in or not.</p>`,
  },
];

function page(title: string, description: string, body: string, o: SiteOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="icon" href="/favicon.svg">
<link rel="stylesheet" href="/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="top">
<a class="brand" href="/">Codefree</a>
<nav aria-label="Site">
<a href="/download/">Download</a>
<a href="/setup/">Set up</a>
<a href="/registry/">Providers</a>
<a href="/signin">Sign in</a>
</nav>
</header>
<main id="main">
${body}
</main>
<footer class="bottom">
<p><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="${esc(o.repoUrl)}">Source</a> (Apache-2.0)</p>
</footer>
</body>
</html>
`;
}

const STEPS = [
  ['Sign in', 'With Google or GitHub. No password, nothing else to set up.'],
  ['Pick a provider', 'Over 150 AI APIs, many with a free tier, or any OpenAI-compatible address.'],
  ['Paste your key', 'It is stored encrypted, and only your own devices get it back.'],
  ['Pick a model', 'The one your tools use. Change it any time, from any of them.'],
  ['Use it', 'In the desktop app, the terminal, your editor and your agents.'],
] as const;

function landing(o: SiteOptions): string {
  return page(
    'Codefree: your AI keys, connected once',
    'Connect your own AI provider keys once and use them from the desktop app, the terminal, your editor and your agents.',
    `<section class="hero">
<h1>Your AI keys, connected once.</h1>
<p class="lead">Codefree connects your own provider keys to every tool you use. Requests go from your device straight to the provider: your prompts and replies never pass through Codefree.</p>
<p class="actions"><a class="button primary" href="/download/">Download</a> <a class="button" href="/signin">Sign in</a> <a class="button" href="/signin?new=1">Sign up</a></p>
</section>
<section aria-labelledby="how">
<h2 id="how">How it works</h2>
<ol class="steps">${STEPS.map(([title, text]) => `<li><strong>${esc(title)}</strong> ${esc(text)}</li>`).join('')}</ol>
</section>
<section aria-labelledby="where">
<h2 id="where">Where you can use it</h2>
<ul class="cards">${CLIENTS.map((c) => `<li><a href="/setup/${c.slug}/">${esc(c.name)}</a><p>${esc(c.blurb)}</p></li>`).join('')}</ul>
</section>
<section aria-labelledby="why">
<h2 id="why">Yours, and free</h2>
<ul class="points">
<li><strong>Your keys.</strong> Bring the keys you already have; free tiers work too. Codefree never resells or shares them.</li>
<li><strong>Your data.</strong> Prompts and replies go straight to the provider. Codefree keeps your settings and, encrypted, your keys.</li>
<li><strong>Free.</strong> Codefree costs nothing, and its source is open.</li>
</ul>
<p>See every provider, tool and MCP server in the <a href="/registry/">registry</a>.</p>
</section>`,
    o,
  );
}

function downloads(o: SiteOptions): string {
  return page(
    'Download Codefree',
    'The desktop app, the CLI and the editor extensions.',
    `<h1>Download</h1>
<section aria-labelledby="desktop"><h2 id="desktop">Desktop app</h2>
<p>For Windows, with macOS and Linux builds too: the <a href="${esc(o.repoUrl)}/releases/latest">latest release</a> has the installers. <a href="/setup/desktop/">How to set it up</a>.</p></section>
<section aria-labelledby="cli"><h2 id="cli">CLI</h2>
${CLI_INSTALL(o).replace('<h2>Install</h2>\n', '')}
<p><a href="/setup/cli/">How to start</a>.</p></section>
<section aria-labelledby="ext"><h2 id="ext">Editor extension</h2>
<p>VS Code: from the <a href="https://marketplace.visualstudio.com/items?itemName=codefree.codefree">Marketplace</a> or <a href="https://open-vsx.org/extension/codefree/codefree">Open VSX</a>. <a href="/setup/vscode/">How to set it up</a>.</p></section>
<section aria-labelledby="more"><h2 id="more">Everything else</h2>
<p>Coding agents, MCP clients and editors that speak ACP use the CLI: see <a href="/setup/">Set up</a>.</p></section>`,
    o,
  );
}

function setupIndex(o: SiteOptions): string {
  return page(
    'Set up Codefree',
    'Set up Codefree in the desktop app, the terminal, your editor, your agents and MCP.',
    `<h1>Set up</h1>
<ul class="cards">${CLIENTS.map((c) => `<li><a href="/setup/${c.slug}/">${esc(c.name)}</a><p>${esc(c.blurb)}</p></li>`).join('')}</ul>`,
    o,
  );
}

function clientPage(c: Client, o: SiteOptions): string {
  return page(`${c.name} · Codefree`, c.blurb, `<h1>${esc(c.name)}</h1>\n${c.body(o)}`, o);
}

const CSS = `/* SPDX-License-Identifier: Apache-2.0 */
/* The design system's tokens (ADR-052; packages/ui styles.css), for pages served as plain files. */
:root { color-scheme: light dark; --fg: #1a1a19; --bg: #fbfbfa; --muted: #5e5e5a; --line: rgba(10, 10, 10, 0.14); --link: #1f5fd6; --code: #f3f3f1; --accent: #1f5fd6; --on-accent: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --fg: #ececea; --bg: #0e0e0f; --muted: #a3a3a0; --line: rgba(255, 255, 255, 0.12); --link: #8fb4fa; --code: #1e1e20; --accent: #6f9ff7; --on-accent: #0e0e0f; } }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.6 "Inter", system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); }
a { color: var(--link); }
a:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }
.skip { position: absolute; left: -9999px; }
.skip:focus { left: 1rem; top: 1rem; background: var(--bg); padding: .5rem; }
.top, main, .bottom { max-width: 56rem; margin: 0 auto; padding: 1rem 1.25rem; }
.top { display: flex; flex-wrap: wrap; gap: 1rem; align-items: baseline; justify-content: space-between; }
.top nav { display: flex; flex-wrap: wrap; gap: 1.25rem; }
.brand { font-weight: 700; font-size: 1.15rem; text-decoration: none; color: var(--fg); }
.bottom { border-top: 1px solid var(--line); color: var(--muted); font-size: .9rem; margin-top: 3rem; }
.hero { padding: 3rem 0 1rem; }
.hero h1 { font-size: clamp(2rem, 5vw, 3rem); line-height: 1.15; margin: 0 0 1rem; }
.lead { font-size: 1.2rem; max-width: 40rem; }
.actions { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1.5rem; }
.button { display: inline-block; padding: .6rem 1.1rem; border: 1px solid var(--line); border-radius: 6px; text-decoration: none; color: var(--fg); font-weight: 600; }
.button.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.steps { padding-left: 1.25rem; } .steps li { margin: .4rem 0; }
.cards { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: 1rem; }
.cards li { border: 1px solid var(--line); border-radius: 8px; padding: 1rem; }
.cards a { font-weight: 600; }
.cards p { margin: .4rem 0 0; color: var(--muted); }
.points { padding-left: 1.25rem; }
code { font-family: "JetBrains Mono", ui-monospace, monospace; background: var(--code); padding: 0 .25rem; border-radius: 3px; overflow-wrap: anywhere; }
pre { background: var(--code); padding: .75rem; overflow-x: auto; border-radius: 6px; }
pre code { padding: 0; }
`;

/** Every public page, by its path in the web build. */
export function buildSite(o: SiteOptions): Map<string, string> {
  const files = new Map<string, string>();
  files.set('index.html', landing(o));
  files.set('site.css', CSS);
  files.set('download/index.html', downloads(o));
  files.set('setup/index.html', setupIndex(o));
  for (const c of CLIENTS) files.set(`setup/${c.slug}/index.html`, clientPage(c, o));
  return files;
}

/**
 * The app's own routes (src/app/router.tsx). Each gets a copy of app.html at `<route>.html`, so a direct visit or a
 * reload is a static file on the Worker (its trailing-slash rules serve `/providers` from `providers.html`).
 */
export const APP_ROUTES = [
  'signin',
  'dashboard',
  'providers',
  'models',
  'usage',
  'profiles',
  'tools',
  'devices',
  'device',
  'connect/vscode',
  'settings',
  'privacy',
  'terms',
] as const;
