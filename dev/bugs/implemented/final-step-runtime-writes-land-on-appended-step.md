# Final-step runtime writes land on a step the final step appended

- **Found:** 2026-12-08 by user (bug-drain run `bug-drain-2026-12-08T22-48-22-834`), investigated by Claude
- **Area:** `src/core/PromptQueue.ts`, `src/core/harness/shared/CliExecutionRunner.ts`
- **Resolution:** fixed in this commit

## Symptom

A codex-cli step reported:

> Step 7 could not resume the codex-cli session because it was not found on this machine. Started a new session. It was trying to resume this session: 1c6ecc31-d0c9-458b-8cba-f3a2478d1090

That ID is a **Claude** session (`~/.claude/projects/-Users-nathan-dev-ctrlyoke-worktrees-bug-fix/1c6ecc31-….jsonl`), from the workflow's claude-cli `finalStep` (pass 2). In the run file, step 6 ("Kill PTY process group on cancel", codex-cli) has `_runtime.sessionId` = that Claude ID. Step 7 had `resumeSession: true`, so it passed the Claude ID to `codex resume`. Step 6's real Codex session (`01a2580a-e034-7e91-8c40-5972770f4cd8`) was never recorded.

## Steps to Reproduce

1. A workflow with 5 steps and a `finalStep` that calls the `append_step` MCP tool while it runs (the bug-drain template does this).
2. The final step appends 2 steps (now `steps.length === 7`) and then exits.
3. When it exits, its session ID and runtime metadata are persisted at `promptIndex` 5 (`steps.length` _when the final step was dispatched_), which is now appended step 6.
4. Step 6 runs with a session ID that belongs to the final step. Any `resumeSession: true` step after it resumes the wrong session, or a session from another harness.

Session log `ctrlyoke-1796763678275.log`, 23:43:46: `mergeStepsFromDisk: Found 2 new steps from disk (MCP append)`. Then 23:43:57.058: `Session ID from output: 1c6ecc31…` → `Persisted live session ID` → written into steps[5].

## Root Cause

The final step is addressed by `promptIndex === steps.length`, a value captured at dispatch time (`WorkflowExecutor` → `session.workflowContext.promptIndex`). `PromptQueue.getRuntimeStep` (`src/core/PromptQueue.ts:2017`) resolves `this.state.steps[promptIndex]` first and only falls back to `finalStep` when that slot is empty. Once a mid-pass `append_step` grows `steps`, the captured index points at a real step. `persistSessionId` / `persistRuntimeMetadata` then silently write the final step's runtime onto it. Any caller that persists by index after an append is affected, including `CliExecutionRunner.persistResolvedSessionId` and `clearPersistedSessionId`.

## Resolution

Harness session persistence now uses the stable queue step ID or final-step
target, so appending queue steps during a final-step pass cannot redirect the
session ID to an appended step. Runtime metadata written at completion continues
to use the current final-step slot. The optional harness-mismatch resume guard
was not added; the attachment ledger stores harness-qualified keys, but the
resume path does not expose a lookup across harnesses.
