# Harness spawns inherit an outer run's statusline variables

- **Found:** 2026-11-30 by an antigravity-cli step of the inline-workflow implementation run, while running `npm test` inside an agy step
- **Area:** `src/core/harness/shared/ProviderStatuslineRegistration.ts`, `src/utils/SpawnEnvironment.ts`, `src/core/harness/shared/CliTransportCoordinator.ts`
- **Resolution:** fixed in this commit

## Symptom

`getInteractiveSpawnEnv()` (`AntigravityHarnessAdapter.ts:539-544`) spreads
`HarnessAdapterUtils.buildProcessEnv()` (the host's `process.env`) and then the
registration's own statusline variables. When statusline tracking is disabled,
`ProviderStatuslineRegistration.buildSpawnEnv()` returns `{}`
(`ProviderStatuslineRegistration.ts:127-142`), so any statusline variables already in the
host environment pass straight through to the spawned harness process.

That happens whenever ctrlyoke itself runs inside a step of another ctrlyoke run (nested
use, or developing ctrlyoke with ctrlyoke): the inner harness process then reports its
statusline to the outer run's sidecar directory.

It isn't limited to agy or to interactive spawns. Every harness that uses the registration
is affected:

| Harness | Variables                                     | Registration                       |
| ------- | --------------------------------------------- | ---------------------------------- |
| claude  | `CTRLYOKE_CLAUDE_STATUSLINE_TOKEN` / `_DIR`   | `ClaudeHarnessAdapter.ts:166`      |
| copilot | `CTRLYOKE_COPILOT_STATUSLINE_TOKEN` / `_DIR`  | `CopilotHarnessAdapter.ts:304`     |
| qwen    | `CTRLYOKE_QWEN_STATUSLINE_TOKEN` / `_DIR`     | `QwenHarnessAdapter.ts:235`        |
| agy     | `CTRLYOKE_AGY_STATUSLINE_TOKEN` / `_DIR`      | `AntigravityHarnessAdapter.ts:258` |
| all     | `CTRLYOKE_STATUSLINE_WORKSPACE_ROOT` (shared) |                                    |

Headless spawns leak the same way: `CliTransportCoordinator.ts:1356-1360` spreads
`buildProcessEnv()` and then `getHeadlessSpawnEnv()`.

## Steps to Reproduce

1. From an antigravity-cli step of a ctrlyoke workflow, run
   `npm run test:extension -- src/test/unit/AntigravityHarnessAdapter.test.ts`.
2. `does not write settings or statusline env when tracking is disabled` fails:
   `CTRLYOKE_AGY_STATUSLINE_DIR` is defined.
3. The same test passes with
   `env -u CTRLYOKE_AGY_STATUSLINE_DIR -u CTRLYOKE_AGY_STATUSLINE_TOKEN -u CTRLYOKE_STATUSLINE_WORKSPACE_ROOT`.

## Root Cause

`buildSpawnEnv()` returns only an overlay, and every caller spreads `buildProcessEnv()`
underneath it (`CliTransportCoordinator.ts` around `:276`, `:348-353` for the PTY, and
`:1357` for headless). An overlay can't delete a key it leaves out.

## Suggested Fix

- Make `ProviderStatuslineRegistration.buildSpawnEnv()` always return its three keys (the
  harness's `_TOKEN` and `_DIR` plus `CTRLYOKE_STATUSLINE_WORKSPACE_ROOT`), set to `undefined`
  when tracking is disabled. This is the pattern Copilot already uses for its own key at
  `CopilotHarnessAdapter.ts:854`.
- **The PTY path needs one more change.** `child_process.spawn` skips `undefined` values, but
  node-pty's env parsing writes the literal string `KEY=undefined`. Strip `undefined` values
  in `withWorkingDirectoryEnv` (`src/utils/SpawnEnvironment.ts:18`), which both spawn paths
  use, so the key ends up absent rather than set to "undefined".
- `ExecutionPreviewService.ts:1760-1766` lists env keys in the preview. Filter out
  `undefined`-valued keys there. That also fixes the existing `COPILOT_PROMPT_TURN_DELIMITER`
  entry.
- Tests:
  - `src/test/unit/ProviderStatuslineRegistration.test.ts`: the assertions around lines 64,
    110, 124 and 139 expect `{}`; update them to expect the undefined-valued keys.
  - `src/test/unit/AntigravityHarnessAdapter.test.ts:522-555`: set the outer variables
    itself, then restore them, so the result doesn't depend on the host environment. Make the
    equivalent changes in the Claude, Copilot and Qwen adapter tests.
  - Add a test that `withWorkingDirectoryEnv` strips `undefined` values.
