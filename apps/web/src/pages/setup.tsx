// SPDX-License-Identifier: Apache-2.0
// Setup (doc/07-clients.md, web app): install the CLI, then one `codefree setup <tool>` per tool, each with a copy
// button.
import { TOOLS } from '@codefree/registry';
import { RELEASES_URL } from '@codefree/shared';
import { useState } from 'react';
import { Button, Page, Panel } from '../components/ui.js';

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

export function SetupPage() {
  return (
    <Page title="Set up your tools">
      <Panel title="1. Install the CLI">
        <Command label="macOS and Linux" command={`curl -fsSL ${RELEASES_URL}/install.sh | sh`} />
        <Command label="Windows (PowerShell)" command={`irm ${RELEASES_URL}/install.ps1 | iex`} />
      </Panel>
      <Panel title="2. Sign in and unlock">
        <Command label="Then approve the code on the Devices page" command="codefree login" />
      </Panel>
      <Panel title="3. Point a tool at your keys">
        <p className="text-sm">
          The CLI runs a gateway on this computer, writes the tool's settings and keeps a backup of the old
          ones. Your requests go straight to the providers.
        </p>
        {TOOLS.map((tool) => (
          <Command key={tool.id} label={tool.name} command={`codefree setup ${tool.id}`} />
        ))}
        <Command label="Any other tool (prints the address and a token)" command="codefree setup generic" />
      </Panel>
      <Panel title="VS Code">
        <p className="text-sm">
          The Codefree extension for VS Code is coming in the next phase. Until then, set up the tools above.
        </p>
      </Panel>
    </Page>
  );
}
