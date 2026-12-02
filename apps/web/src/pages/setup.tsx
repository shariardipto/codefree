// SPDX-License-Identifier: Apache-2.0
// Setup (doc/07-clients.md, web app): install the CLI, then one `codefree setup <tool>` per tool, each with a copy
// button.
import { TOOLS } from '@codefree/registry';
import { RELEASES_URL } from '@codefree/shared';
import { useEffect, useState } from 'react';
import { Badge, Button, Notice, Page, Panel } from '../components/ui.js';
import { type AgentStatus, desktopBridge } from '../lib/desktop.js';

function Command({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="flex-1 rounded-md bg-zinc-100 px-3 py-2 font-mono text-sm break-all dark:bg-zinc-800">
          {command}
        </code>
        <Button
          variant="secondary"
          aria-label={`Copy: ${command}`}
          onClick={async () => {
            await navigator.clipboard.writeText(command);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

/** The Agents panel in the desktop app (ADR-050): each tool installed or connected, with Connect and Undo. */
function Agents() {
  const bridge = desktopBridge();
  const [tools, setTools] = useState<AgentStatus[] | null>(null);
  const [shown, setShown] = useState<{ tool: string; text: string; fields?: Record<string, string> } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const load = async () => setTools((await bridge?.agents?.())?.tools ?? []);
  useEffect(() => {
    if (bridge?.agents) void load();
  }, []);
  if (!bridge?.agents) return null;
  const act = async (action: 'connect' | 'undo', tool: AgentStatus) => {
    setBusy(true);
    try {
      const done = await bridge.agent?.(action, tool.id);
      const failed = done?.body
        ? (JSON.parse(done.body) as { error?: { message?: string } }).error?.message
        : undefined;
      setShown({
        tool: tool.id,
        text:
          failed ??
          (action === 'undo'
            ? done?.restored
              ? `Put back ${tool.name}'s config from its backup.`
              : done?.removed
                ? `Removed the config Codefree wrote for ${tool.name}.`
                : `${tool.name}'s Codefree key no longer works.`
            : done?.fields
              ? `Open ${tool.name}'s settings and enter these:`
              : `Configured ${tool.name}: ${done?.path ?? ''}${done?.backup ? ` (backup: ${done.backup})` : ''}.`),
        ...(done?.fields ? { fields: done.fields } : {}),
      });
      await load();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Agents on this computer">
      {shown && (
        <Notice>
          {shown.text}
          {shown.fields && (
            <ul className="mt-2">
              {Object.entries(shown.fields).map(([k, v]) => (
                <li key={k}>
                  {k}: <code>{v}</code>
                </li>
              ))}
            </ul>
          )}
        </Notice>
      )}
      <ul className="cf-list" aria-label="Agents">
        {(tools ?? []).map((tool) => (
          <li key={tool.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {tool.name}{' '}
              {tool.connected ? (
                <Badge tone="good">Connected</Badge>
              ) : tool.installed ? (
                <Badge>Installed</Badge>
              ) : tool.installed === false ? (
                <Badge>Not found</Badge>
              ) : null}
            </span>
            <span className="flex gap-2">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void act('connect', tool)}
                aria-label={`Connect ${tool.name}`}
              >
                Connect
              </Button>
              {tool.connected && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void act('undo', tool)}
                  aria-label={`Undo ${tool.name}`}
                >
                  Undo
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** One tool's setup page (ADR-050): the command, and what it writes or the values to paste. */
export function ToolPage() {
  const id = new URLSearchParams(location.search).get('id') ?? '';
  const tool = TOOLS.find((t) => t.id === id);
  if (!tool)
    return (
      <Page title="Tool">
        <p>No tool called {id}.</p>
      </Page>
    );
  return (
    <Page title={`Set up ${tool.name}`}>
      <Panel title="With the CLI">
        <Command label="Point it at your free models" command={`codefree setup ${tool.id}`} />
        <Command label="See the change first" command={`codefree setup ${tool.id} --dry-run`} />
        <Command label="Undo it" command={`codefree setup ${tool.id} --undo`} />
      </Panel>
      <Panel title="What it does">
        {tool.config.kind === 'manual' ? (
          <>
            <p className="cf-hint">
              {tool.name} keeps its settings itself: setup prints these, with your address and key.
            </p>
            <ul className="cf-list" aria-label="Values to paste">
              {Object.entries(tool.config.fields ?? {}).map(([k, v]) => (
                <li key={k}>
                  {k}: <code>{v}</code>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>
            It merges Codefree into <code>{tool.config.path}</code>, after a backup of the old file, and undo
            puts the backup back.
          </p>
        )}
      </Panel>
    </Page>
  );
}

export function SetupPage() {
  return (
    <Page title="Set up your tools">
      <Agents />
      <Panel title="1. Install the CLI">
        <Command label="macOS and Linux" command={`curl -fsSL ${RELEASES_URL}/install.sh | sh`} />
        <Command label="Windows (PowerShell)" command={`irm ${RELEASES_URL}/install.ps1 | iex`} />
      </Panel>
      <Panel title="2. Sign in">
        <Command label="Then approve the code on the Devices page" command="codefree login" />
      </Panel>
      <Panel title="3. Point a tool at your keys">
        <p className="text-sm">
          The CLI runs a gateway on this computer, writes the tool's settings and keeps a backup of the old
          ones. Your requests go straight to the providers.
        </p>
        {TOOLS.map((tool) => (
          <div key={tool.id} className="flex flex-col gap-1">
            <Command label={tool.name} command={`codefree setup ${tool.id}`} />
            <a className="text-sm" href={`/tool?id=${tool.id}`}>
              How to set up {tool.name}
            </a>
          </div>
        ))}
        <Command label="Any other tool (prints the address and a token)" command="codefree setup generic" />
      </Panel>
    </Page>
  );
}
