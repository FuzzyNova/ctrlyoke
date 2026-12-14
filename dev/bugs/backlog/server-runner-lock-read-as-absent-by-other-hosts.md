# A `ctrlyoke server` runner lock reads as absent to every other process

- **Found:** 2026-12-14 by Claude Code (while planning `dev/backlog/BACKGROUND_WORKSPACE_HOST_PLAN.md`)
- **Area:** `src/utils/WorkflowLockInspector.ts`
- **Severity:** medium

## Symptom

While `ctrlyoke server` is executing a workflow, a VS Code window or a CLI open on the same
project does not see that run as running elsewhere. There is no external-run watch, no "running
via …" banner, and no Stop. `ctrlyoke status` and `ctrlyoke wait` report its lock as absent.

## Steps to Reproduce

1. Run `ctrlyoke server` in a workspace and start a workflow from its browser dashboard.
2. Open the same workspace in VS Code.
3. The run is not listed as running, and its lineage looks idle.

## Root Cause

The server host writes locks with `runner: RUNNER_IDS.SERVER` (`src/platform/NodeHostServices.ts`,
`runner` passed to the orchestrator). `isWorkflowRunnerLock` (`src/utils/WorkflowLockInspector.ts:246`)
accepts only `RUNNER_IDS.VSCODE` and `RUNNER_IDS.CLI`, so `inspectWorkflowLockOwnership` returns
`WORKFLOW_LOCK_LIVENESS.ABSENT` for a live server lock (line 126). Everything built on the
inspector (`ExternalExecutionResolver`, `ExternalRunWatchCoordinator`, `RunStateWatcher`,
`GlobalWorkflowStatusService`) inherits the miss. `externalRunner.ts` also has no label for a
server owner, and no test covers a server-runner lock.

Lock acquisition is unaffected (it is an exclusive `wx` create), so two hosts still cannot run
the same lineage at once. The damage is to observation and stop.

## Suggested Fix

Accept every `RunnerId` in `isWorkflowRunnerLock` (check membership in `RUNNER_IDS` values rather
than listing them). Add a server label in `src/ui/webview-react/utils/externalRunner.ts`. Make
`ExternalRunWatchCoordinator.stopExternalRunSession` (which special-cases `RUNNER_IDS.CLI` at
line 1441) use the stop-request file for server owners. Add inspector and coordinator tests for
a server-runner lock.
