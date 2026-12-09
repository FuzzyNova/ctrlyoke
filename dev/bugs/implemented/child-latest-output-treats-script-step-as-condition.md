# A child's Latest output shows the previous step's response before a final script step

- **Found:** 2026-12-09 by bug-hunt final step (pass 3)
- **Area:** `src/ui/webview-react/utils/childRunLatestRows.ts`
- **Resolution:** fixed in this commit

## Symptom

A workflow step's child run has step 1 a prompt step and step 2 a plain script
step (e.g. `npm test`). When the child finishes, the parent's **Latest output**
under the workflow step shows step 1's last response followed by step 2's
command, output, verdict and exit line. `docs/workflows/sub-workflow-steps.md`
(~line 901) says a script step shows only "a script step's command, output and
exit code"; the "response the condition checked" form is for an end condition.
The display presents an unrelated earlier step as if the script had checked it.

## Steps to Reproduce

In `src/ui/webview-react/test/utils/outputRowsChildLatestEvent.test.ts`, build
a completed child with a prompt entry (`textEvent("Step 1 answer")`, step 0)
followed by `scriptEntry("all good", { target: step 1, phase: PROMPT, verdict: true })`.
The settled rows are
`['sub-workflow-latest-label','structured-event','script-command','script-output','script-verdict','stats']`:
the `structured-event` row is step 1's response and should not be there.

## Root Cause

`selectLastBlock` treats any block containing a `SCRIPT_VERDICT` row as an
end-condition block and prepends the last event of the previous non-verdict
block. But `ScriptExecutionReporter.report`
(`src/core/orchestration/ScriptExecutionReporter.ts` ~372) attaches
`scriptVerdict` to every non-cancelled script, script steps included, and
`buildOutputRows` emits a `SCRIPT_VERDICT` row for it whatever its source. The
existing test "shows a script step's whole block, its exit line included" uses
a `scriptEntry` without a verdict, which real script steps never produce.

## Suggested Fix

Decide "this block is a condition check" by the attempt's phase/source
(`END_CONDITION`/`PRE_CONDITION`, or `SCRIPT_OUTPUT_SOURCES.END_CONDITION` /
`PRE_CONDITION`), not by the presence of a verdict row; a script step then
falls through to the `SCRIPT_COMMAND` branch. Give the existing script-step
test's entry `verdict: true` so it matches real data.
