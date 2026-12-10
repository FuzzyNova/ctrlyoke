# CLI history and `--json` results ignore sub-workflow step attempts

- **Found:** 2026-12-09 by the bug-hunt workflow final step (claude-cli subagent)
- **Area:** `src/cli/HistoryInspectionCommands.ts` (`collectHistoryAttemptIndex`), `src/core/orchestration/RunOutputResolver.ts` (attempt projection), `src/cli/CliJsonResultBuilder.ts` (`buildStepResult`), `src/types/CtrlYokeTypes.ts` (`getExecutionRuntime`)
  - **Resolution:** fixed in this commit

## Symptom

A workflow step (`type: workflow`) that ran, finished, or failed is invisible to
every CLI command that works from attempts:

- `ctrlyoke run --json` and `continue --json` report it as `"status":"completed"`
  (or `failed`), but with `"attempts":0`, `"lastAttempt":null`, and null
  `startedAt`, `completedAt` and `durationMs`.
- `history show --step N --attempt 1`, `--attempt latest`, and `--limit/--tail`
  print only the `Run:` line and exit 0. `--attempt 99` also exits 0. For a
  prompt or script step it fails with exit code 2 and names the valid range, as
  `docs/cli/ctrlyoke.md` documents.
- `history show --step latest` renders the step before it, even though the
  workflow step ran last. While the child runs, `--step running` says "No attempt
  is running in this run".
- `history steps` lists it with `ATTEMPTS 0` and elapsed `—`.

## Steps to Reproduce

Using `node out/cli.js` in a scratch git repo:

```yaml
# sub/child.ctrlyoke.yaml
name: Child
steps: [{ type: script, script: echo child }]
# p.ctrlyoke.yaml
name: Parent
steps:
  - { type: script, script: echo parent }
  - { type: workflow, name: kid, workflow: sub/child.ctrlyoke.yaml }
```

1. `ctrlyoke run p.ctrlyoke.yaml --json` returns exit 0, and `steps[1]` has
   `attempts: 0`, `lastAttempt: null`, and null timing.
2. `ctrlyoke history show --workflow <key> --step 1 --attempt 1` prints nothing
   and exits 0. `--step 1` alone shows "Attempt completed".
3. `ctrlyoke history steps --workflow <key>` shows step 1 with `ATTEMPTS 0`.

## Root Cause

A workflow step never writes `attemptStarted`. `SubWorkflowStepRunner` calls only
the runtime state machine's `beginAttempt`, and on settle
`OutputHistoryManager.recordSubWorkflowSettled` writes `subWorkflowSettled`.
`TIMELINE_ATTEMPT_KINDS` has no workflow kind. `collectHistoryAttemptIndex`
(`HistoryInspectionCommands.ts:452`) and the `run --json` attempt projection in
`RunOutputResolver.ts` build their attempt index only from `ATTEMPT_STARTED`, so
the step has no entry. That makes the selectors match nothing, skips the range
check, and leaves the step out of `latest` and `running`.

Separately, `buildStepResult` (`CliJsonResultBuilder.ts:636-662`) takes timing
from `getExecutionRuntime` (`CtrlYokeTypes.ts:1911`), which returns `undefined`
for anything that is not a prompt or script step. So the workflow step's
`_runtime.startedAt` and `completedAt` are never read.

## Suggested Fix

- Prefer a reader-side fix, so the timeline format does not change. In the
  attempt index and the `run --json` projection, count a workflow step's
  `subWorkflowSettled` event (with its target, `runIndex` and `attemptIndex`) as
  one attempt of that step.
- Also treat a running workflow step (from the run's runtime state) as the
  running or latest attempt. With this, `--attempt N`, the range check,
  `latest`, `running` and paging behave as they do for other steps.
- Writing a new `attemptStarted` kind would also work. That is a persisted
  timeline change, though, and old runs would still need the reader fallback.
- Give workflow steps timing in `buildStepResult` from their own `_runtime`. A
  shared accessor is better than widening `getExecutionRuntime`, if other
  callers rely on it being limited to prompt and script steps.
- Tests:
  - `src/test/unit/HistoryInspectionCommands.test.ts`: `--attempt 1`,
    `--attempt 99` (exit 2), and `--step latest` on a workflow step.
  - `src/test/unit/CliJsonResultBuilder.test.ts`: attempts and timing for a
    settled workflow step.
