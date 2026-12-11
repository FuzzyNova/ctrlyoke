# CLI root output golden test fails on the first Copilot run in a home directory

- **Found:** 2026-12-11 by Claude Code, verifying the 0.11.0 release fixes in a Linux container
- **Area:** `src/test/integration/cli-subworkflow.integration.test.ts`
- **Resolution:** fixed in this commit

## Symptom

`CLI sub-workflow runs > keeps the root run's progress output unprefixed` fails some
runs and passes others. When it fails, the CLI output has one extra line before the
first step's command row:

```
ctrlyoke is now showing its own statusline for Copilot. Settings → Status Line to change this.
```

so `normalizeOutput(run.stdout, root)` no longer equals `ROOT_GOLDEN_OUTPUT`.

## Steps to Reproduce

1. In a fresh Linux container (`node:22-bookworm`, nothing in `~/.copilot`), run
   `xvfb-run -a node out/test/runTest.js out/test/integration/cli-subworkflow.integration.test.js --grep "progress output unprefixed"`.
2. The first run fails with the extra line above. Running it again in the same
   container passes.

## Root Cause

`fakeCopilotEnv()` isolates `CTRLYOKE_HOME` but not Copilot's own home, so the CLI
under test resolves Copilot's settings to the real `~/.copilot` (`getCopilotHomeDir()`
in `src/utils/HarnessHome.ts`). The first Copilot step on a machine installs
ctrlyoke's statusline there, and `CliIntegration.notifyStatuslineInstall()` prints the
one-time notice. Whether this test sees it depends on test order (on CI an earlier
Copilot test usually spends it) and on the machine's state. On a developer machine
the tests also write ctrlyoke's statusline into the developer's real Copilot settings.

## Suggested Fix

Give `fakeCopilotEnv()` its own `COPILOT_HOME` under the test root, and have the
golden test run the workflow once before the run it compares, so the one-time notice
is spent whatever the user's statusline settings are.
