## What this changes

<!-- One or two sentences. -->

## For a registry entry (registry/providers, tools or mcp)

<!-- Delete this part if the pull request doesn't touch registry/. See registry/CONTRIBUTING.md. -->

- [ ] One manifest per file, named `<id>.yaml`, starting with `# SPDX-License-Identifier: CC0-1.0`
- [ ] I ran `pnpm --filter @codefree/registry build:directory` and `pnpm --filter @codefree/registry test`, and both pass
- [ ] A provider: its terms allow a person's own key in a third-party client. Terms:
- [ ] An MCP server: I checked its source and license, and the manifest names the settings it reads, never their values
- [ ] There's no key, token or personal data in any file
