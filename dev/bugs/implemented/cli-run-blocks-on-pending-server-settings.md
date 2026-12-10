# `ctrlyoke run` stops with exit 2 when only server settings await approval

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/cli/WorkspaceSettingsTrustCommands.ts`, `src/cli/ServerCommand.ts`, `src/ui/WorkspaceSettingsTrustPrompt.ts`
- **Resolution:** fixed in this commit

## Symptom

Since 326b043e8, `server.autoStart`, a non-loopback `server.bindAddress`
and `server.tls.certPath`/`keyPath` are sensitive workspace settings. The
CLI `run` family's gate, `ensureWorkspaceSettingsDecided`, blocks on every
undecided sensitive value, so these are now included:

```
This workspace's settings choose programs for ctrlyoke to run:
  - Start hosted server automatically: enabled
Error: these have not been approved...
```

A repo whose workspace settings commit `{"server":{"autoStart":true}}` ran
fine in CLI CI with v0.10.0. Now a non-interactive `ctrlyoke run` exits 2,
and an interactive one asks an irrelevant question. Server settings have no
effect on running a workflow. Exit codes are a stated compatibility contract.

Two related problems:

- `ctrlyoke server` (`src/cli/ServerCommand.ts`, around lines 274-288) reads
  the gated `getAll().server` but never asks or warns. A workspace
  `bindAddress: "0.0.0.0"` or certificate paths are silently replaced by
  `127.0.0.1` or a generated certificate. `docs/cli/server.md` says
  "ctrlyoke asks for approval before applying those file values".
- The heading above, the CLI's "don't choose any programs to run" message,
  and the VS Code prompt (`src/ui/WorkspaceSettingsTrustPrompt.ts`, around
  lines 68-71: "choose N program(s) for ctrlyoke to run", "pick a shell,
  hook, MCP server, harness flag or script") describe server values as
  programs, which they aren't.

## Steps to Reproduce

1. Use an empty user settings file and a workspace settings file containing
   `{"server":{"autoStart":true}}`.
2. Run `ctrlyoke run <workflow>` non-interactively.
3. It exits 2 with the message above. Confirmed with a scratch test (bug-hunt
   pass 12).

## Root Cause

`ensureWorkspaceSettingsDecided` filters only on `decision === undefined`.
It has no notion of which sensitive settings matter to a run. The `server`
command has no gate at all, and the only `onUndecided` listener is in
`src/extension.ts`.

## Suggested Fix

- Give the `server.*` requests a way to be told apart, for example a
  descriptor flag or a check on the setting path against a single-sourced
  list of server setting paths. Then the `run` gate skips them.
- Run a server-only variant of the gate in `ctrlyoke server` before
  `resolveServerSettings`: ask in a terminal; when non-interactive, warn and
  name `ctrlyoke trust-workspace-settings` while the server starts with the
  safe values.
- Reword the CLI heading and messages and the VS Code prompt so they cover
  server values as well as programs, for example "settings that run programs
  or expose the hosted server".
- Tests: the CLI trust tests for `WorkspaceSettingsTrustCommands.ts`, and
  `ServerCommand` tests.
