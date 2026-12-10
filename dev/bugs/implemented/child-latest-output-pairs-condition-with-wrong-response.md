# Child run "latest output" pairs a condition with another step's response

- **Found:** 2026-12-09 by the bug-hunt workflow final step (claude-cli subagent)
- **Area:** `src/ui/webview-react/utils/childRunLatestRows.ts` (`selectLastBlock`, `isConditionBlock`)
- **Resolution:** fixed in this commit

## Symptom

When a settled child run's last block is a condition script, the parent's
sub-workflow row shows that condition below a response from a different step,
or below a status line instead of a response. The docs
(`docs/workflows/sub-workflow-steps.md`, the settled-child section) promise "the
response the condition checked".

Two observed cases:

1. **Pre-condition failure.** The child has step 1 (a prompt that answers "Step 1
   answer"), step 2 (a script step), and step 3 (a prompt whose pre-condition
   fails with `onFail: stopWorkflow`). The parent shows "Step 1 answer" followed
   by step 3's pre-condition block, as if that answer were what the pre-condition
   checked. Step 2, which ran in between, is not shown. A pre-condition runs
   before its step's prompt, so it never has a response to pair with.
2. **Status line between a response and its end condition.** For example, the
   Qwen model-fallback warning that `WorkflowExecutor` writes after the final
   aggregate. The parent shows the warning plus the end-condition block, and the
   response is missing.

## Steps to Reproduce

In `src/ui/webview-react/test/utils/outputRowsChildLatestEvent.test.ts`, build
the entries the way the existing "does not show the previous response before a
final script step" test does. Then add a `PRE_CONDITION` script entry for step
index 2 as the last entry, and assert that no `STRUCTURED_EVENT` row is
selected. The assertion fails with `["{\"text\":\"Step 1 answer\"}"]`. This was
confirmed with a temporary test.

## Root Cause

`selectLastBlock` (`childRunLatestRows.ts:246-262`) handles a last block that is
a condition (end or pre) by prepending the nearest earlier block with no
`SCRIPT_VERDICT` row. It never checks that this block is the condition's own
prompt attempt (same target, `runIndex` and `attemptIndex`). Since `5ce75536f`
every script step has a verdict row, so the search skips script steps and keeps
walking back to any earlier prompt or status block.

## Suggested Fix

- Prepend a response only when the last block is an **end** condition, and only
  the block for the prompt attempt with the same target, `runIndex` and
  `attemptIndex` as the condition. Skip status blocks while looking.
- Show a pre-condition block on its own.
- Test this in `outputRowsChildLatestEvent.test.ts`. Cover a pre-condition as
  the last block, a status line between the response and its end condition,
  and an end condition whose own response is present (which must still be
  prepended).
