# Final-step runtime writes land on a step the final step appended

- **Found:** 2026-12-08 by user (bug-drain run `bug-drain-2026-12-08T22-48-22-834`), investigated by Claude
- **Area:** `src/core/PromptQueue.ts`, `src/core/harness/shared/CliExecutionRunner.ts`
- **Severity:** high

## Symptom

A codex-cli step reported:

> Step 7 could not resume the codex-cli session because it was not found on this machine. Started a new session. It was trying to resume this session: 1c6ecc31-d0c9-458b-8cba-f3a2478d1090

That ID is a **Claude** session (`~/.claude/projects/-Users-nathan-dev-ctrlyoke-worktrees-bug-fix/1c6ecc31-….jsonl`), from the workflow's claude-cli `finalStep` (pass 2). In the run file, step 6 ("Kill PTY process group on cancel", codex-cli) has `_runtime.sessionId` = that Claude ID. Step 7 had `resumeSession: true`, so it passed the Claude ID to `codex resume`. Step 6's real Codex session (`01a2580a-e034-7e91-8c40-5972770f4cd8`) was never recorded.

## Steps to Reproduce

1. A workflow with 5 steps and a `finalStep` that calls the `append_step` MCP tool while it runs (the bug-drain template does this).
2. The final step appends 2 steps (now `steps.length === 7`) and then exits.
3. When it exits, its session ID and runtime metadata are persisted at `promptIndex` 5 (`steps.length` *when the final step was dispatched*), which is now appended step 6.
4. Step 6 runs with a session ID that belongs to the final step. Any `resumeSession: true` step after it resumes the wrong session, or a session from another harness.

Session log `ctrlyoke-1796763678275.log`, 23:43:46: `mergeStepsFromDisk: Found 2 new steps from disk (MCP append)`. Then 23:43:57.058: `Session ID from output: 1c6ecc31…` → `Persisted live session ID` → written into steps[5].

## Root Cause

The final step is addressed by `promptIndex === steps.length`, a value captured at dispatch time (`WorkflowExecutor` → `session.workflowContext.promptIndex`). `PromptQueue.getRuntimeStep` (`src/core/PromptQueue.ts:2017`) resolves `this.state.steps[promptIndex]` first and only falls back to `finalStep` when that slot is empty. Once a mid-pass `append_step` grows `steps`, the captured index points at a real step. `persistSessionId` / `persistRuntimeMetadata` then silently write the final step's runtime onto it. Any caller that persists by index after an append is affected, including `CliExecutionRunner.persistResolvedSessionId` and `clearPersistedSessionId`.

## Suggested Fix

Address the final step by identity rather than by a length-derived index. Options: a distinct target (e.g. the `{ kind: "finalStep", loopIndex }` shape the timeline already uses) carried in `workflowContext`; or persisting by `stepId` (the queue already has `findStepIndexById`). At minimum, `getRuntimeStep` must not resolve a final-step address to a queue step. Add a test that appends steps during a final-step pass and asserts that the final step's `sessionId` lands on `finalStep._runtime` and that the appended steps' `_runtime` stays clean. Also consider having the resume path refuse a stored session ID whose `session-attachments.json` entry names a different harness (`claude-cli:1c6ecc31…` was recorded correctly there). That would turn this class of mismatch into a clear warning.
