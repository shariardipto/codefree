# Codefree

A coding agent that runs on your own AI keys. Connect your providers once in Codefree, and use them here, in the
terminal and in your other tools. Requests go from your machine straight to the provider; Codefree's servers never
see your keys, prompts or code.

## What it does

- **Chat with the agent** in the Codefree panel, in one of three modes: Ask before edits, Edit automatically, or Plan.
- **Review every change.** Each edit asks first (in Ask mode) and shows its diff. After a task, open any changed
  file next to how it was, then keep it or undo it. Undo all puts every file back.
- **Commands are rated.** Safe ones, like running the tests, can be allowed for the session. Anything else asks
  every time, and some commands are never run.
- **Ask about this** (select code, right-click) and **Fix with Codefree** (a quick fix on errors and warnings).
- **Secret files stay out:** `.env` files, keys and credentials are never read or sent to a model.

## Getting started

1. Open a folder you trust.
2. Open the Codefree view in the activity bar and choose **Start the agent**. If the Codefree CLI isn't installed,
   the extension offers to download it from the release on GitHub, checked against its published checksum.
3. Add a provider key with the CLI (`codefree providers add <provider>`), or sign in to sync the keys you added on
   the web (**Sign in** in the panel).

The extension works without an account. Signing in syncs your connections, end-to-end encrypted.

## Settings

- `codefree.server`: the Codefree API to sign in to, for a self-hosted server.
- `codefree.cliPath`: the `codefree` CLI to run, if it isn't on PATH.

Codefree is open source under the Apache 2.0 license: https://github.com/shariardipto/codefree
