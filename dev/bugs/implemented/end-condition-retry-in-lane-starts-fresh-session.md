# End-condition retry in a lane child run starts a fresh session and loses the task

- **Found:** 2026-12-18 by the orchestrator final step (editable running sub-workflow settings plan, round 1 review)
- **Area:** `src/core/WorkflowExecutor.ts` (`createSendRetryPromptCallback`), `src/core/EndConditionHandler.ts`
- **Resolution:** fixed in this commit

## Symptom

Two Codex (`codex-cli`, headless) lanes, queued with `worktree: { use: "lane" }`,
`resumeSession: false` and `endCondition: { use: "made-commits" }`, each ended their
first attempt after about 16 seconds without changing anything. The `made-commits`
retry prompt ("No commit was made… Finish the work…") was then sent in a **new**
Codex session, so the agent never saw the task. Both agents ran `npm test` and
made an empty commit, and both lanes reported `completed` with `filesChanged=0`.

The session log shows, for each lane, the first attempt's session ID being saved
and, about 50 ms later, the retry failing to find it:

```
[CliPromptRuntimeCoordinator] Saved runtime metadata to working file (sessionId: 01a28a30-3e76-…)
INFO: Validation failed, retrying (attempt 1/2)...
WARN: [CodexHarnessAdapter] Resume requested but no session ID available
```

The step's recorded `stepRuntime.p1.sessionId` in the child's `run.json` is the
retry's new session, not the first attempt's.

The docs say an end-condition retry continues the step's session by default
(`resumeSessionOnRetry` defaults to `true`; `docs/workflows/session-management.md`).

## Steps to Reproduce

1. From an orchestrator, `append_step` a lane on `codex-cli` headless with
   `resumeSession: false` and a `made-commits` end condition, whose agent ends
   its turn without committing.
2. Watch the retry: it spawns `codex app-server` without resuming, and the new
   session's only user message is the retry prompt.

## Root Cause

Confirmed, and not specific to lanes: it hit every headless end-condition
retry, for queue steps and the final step alike. `EndConditionHandler` builds
the retry step with `resumeSession: true` and no `sessionId`, so
`SessionResolver` takes its auto-resume path. That path searches only the
steps _before_ `groupStartBoundary` (the step's own index), never the step's
own first attempt. A retry on the first step (or on a step with no earlier
same-harness step) therefore got `resumeSession: true` with no ID and started
fresh. A later step silently resumed the previous step's session. Interactive
runs hid this because terminal reuse continues the live TUI anyway. The
executor's `resumedSessionId` was read correctly but used only for re-sends
after a failed retry send, and there it went through the same resolver and was
lost too.

The fix: `createSendRetryPromptCallback` reads the attempt's session through
`PromptQueue.getRuntimeSessionId(runtimeTarget)` (the object
`persistSessionId` writes, addressed by step ID) and passes it as the
dispatch's `preflightSession`, which `CliSessionResolverAdapter` uses instead
of the resolver. When the attempt recorded no session, the retry sends the
original prompt ahead of the retry prompt.

### Original hypothesis

`EndConditionHandler` builds the retry step with
`resumeSession: resumeSessionOnRetry ?? true` and deletes `sessionId`; the
callback in `WorkflowExecutor.createSendRetryPromptCallback` looks the session
up through `getExecutionRuntime(state.steps[target.stepIndex])?.sessionId`. In a
joined child (lane) run, the session ID is persisted to the child's `run.json`
`stepRuntime`, and the in-memory queue step the retry reads apparently does not
carry it yet, so the adapter gets `resumeSession: true` with no session ID.
Check whether the same happens for a top-level step and for other harnesses.

## Suggested Fix

Make the retry read the attempt's session ID from the same place the attempt
recorded it (the in-memory runtime updated by `persistSessionId`, for top-level
and joined child queues alike). As a backstop, when resume is requested and no
session ID exists, send the retry prompt together with the original prompt, so a
fresh session still has the task. Add a test with a joined child queue whose
first attempt fails its end condition and assert that the retry resumes the
first attempt's session.
