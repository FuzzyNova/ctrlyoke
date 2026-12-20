<p align="center">
  <img src="https://ctrlyoke.dev/docs/screenshots/ctrlyoke-logo.png" alt="ctrlyoke logo" width="128" height="128">
</p>

# ctrlyoke

**One interface for every CLI coding agent.** Have a conversation with your coding agent
(Claude Code, Codex, Copilot CLI, and more) in a prompt editor that understands your project.
Or hand it a whole spec and let a workflow run it until it's done.

This package is ctrlyoke without VS Code. It works with Claude Code, Codex, Copilot CLI,
OpenCode, Qwen Code, and Antigravity. ctrlyoke doesn't bundle or replace any of these CLIs: it
calls the ones you've installed and signed in to.

- **`ctrlyoke server`** opens the full ctrlyoke dashboard in a browser: the prompt editor,
  the live terminal, streaming output with diffs and undo, searchable history, the workflow
  builder, and a workspace viewer with an editor, language servers, and source control.
- **`ctrlyoke run`** runs workflows from a terminal or CI.
- **`ctrlyoke-mcp`** is ctrlyoke's MCP server, which lets an agent read its run and queue more
  steps.

![A six-step workflow running in the ctrlyoke dashboard, each step on a different harness, with output streaming beside the step list](https://ctrlyoke.dev/docs/screenshots/readme-demo-900x600.gif)

> **License:** ctrlyoke is source-available commercial software, not open source. By
> installing or using it, you accept the
> [ctrlyoke Commercial License](https://ctrlyoke.dev/terms/) included in this package as
> `LICENSE.md`. It is free for individuals and for organizations under USD $10 million in
> revenue with fewer than 250 people.

## Get started

```sh
npm install -g ctrlyoke

# Open the dashboard in a browser, from your project's directory
ctrlyoke server --open

# Or run a workflow from a terminal or CI
ctrlyoke validate my-workflow.ctrlyoke.yaml
ctrlyoke run my-workflow.ctrlyoke.yaml
```

Or without installing: `npx ctrlyoke server` or `npx ctrlyoke --help`.

Requires Node.js 22.12 or later, and at least one supported harness installed and signed in.

## The dashboard in a browser

`ctrlyoke server` gives you the same dashboard as the VS Code extension. Use it for one prompt
at a time, the way you'd use the CLI on its own, or build a workflow that picks a harness and
model for each step and keeps going without you re-prompting each one. Build workflows visually
in the dashboard or write them as YAML or JSON, whichever you prefer.

The dashboard on `localhost` is free. Opening it from another device (over your LAN or a VPN),
HTTPS, and the QR code need [Pro](https://ctrlyoke.dev/docs/pro/) or the 14-day remote-access
trial, which needs no card. See the
[`ctrlyoke server` guide](https://ctrlyoke.dev/docs/cli/server).

![The browser dashboard's Source Control pane: changed files, a diff, the commit box, and the commit history graph](https://ctrlyoke.dev/docs/screenshots/workspace-viewer-source-control-1600x1000.png)

## Using it with the VS Code extension

The ctrlyoke VS Code extension already includes this CLI and puts it on `PATH` in VS Code's
integrated terminals, so you don't need this package there. Install it for servers,
containers, CI, and terminals outside VS Code. If you use both, keep this package on the same
version as the extension: `npm install -g ctrlyoke@<extension version>`. The CLI warns when it
is older than the installed extension.

## Documentation

- [`ctrlyoke server`](https://ctrlyoke.dev/docs/cli/server)
- [CLI reference](https://ctrlyoke.dev/docs/cli/)
- [Documentation](https://ctrlyoke.dev/docs/)

## License

Commercial license with free-use terms; see the [ctrlyoke Commercial License](https://ctrlyoke.dev/terms) (also in `LICENSE.md`). The bundled workflow templates, examples, and schemas are separately licensed under MIT-0 (`LICENSE-MIT-0`). Third-party notices are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
