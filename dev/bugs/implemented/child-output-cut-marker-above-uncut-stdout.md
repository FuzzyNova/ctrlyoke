# Child output "earlier output is cut" marker sits above stdout that was not cut

- **Found:** 2026-12-09 by the bug-hunt workflow final step (claude-cli subagent)
- **Area:** `src/core/orchestration/ChildRunLatestOutput.ts` (`trimScript`, `isCut`), `src/ui/webview-react/utils/outputRows.ts` (cut marker, around line 2484)
- **Resolution:** fixed in this commit

## Symptom

Under a sub-workflow step, a child's script output (script step, pre-condition,
or end condition) whose **stderr** is longer than the tail window is shown with
the "earlier output is cut here" marker above its first **stdout** line. But
stdout was kept whole. The real gap is in the middle, where the stderr tail
starts, and the first kept stderr line is usually a fragment because the tail
is cut by character count. Failing test runs write mostly to stderr, so this is
the common case.

## Steps to Reproduce

Confirmed with a temporary test in
`src/ui/webview-react/test/utils/outputRowsChildLatestEvent.test.ts`:

1. Build a script entry with `stdout: "stdout kept whole"` and a stderr longer
   than 16 KB, and list its attempt in `cutScriptOutput`.
2. Expand **show full output**.
3. The first row, "stdout kept whole", carries `outputCut: true`.

## Root Cause

The host trims stdout and stderr separately to `WINDOW_TEXT_CHARS`
(`ChildRunLatestOutput.ts:105-116`). It then reports only one flag per attempt
(`cutScriptOutput`: a list of identity keys) when **either** stream was cut. The
webview joins the streams as `stdout + "\n" + stderr` (`getScriptOutputText`) and
always puts the marker above line 0.

## Suggested Fix

- Report which stream was cut: for example, make each `cutScriptOutput` entry
  `{ key, stdout: boolean, stderr: boolean }`. `ChildRunLatestOutput` is a
  dashboard message, not persisted state, so the field can change shape.
- Put the marker above the line where a cut stream's kept tail begins, so
  that a stdout-only cut keeps the marker at line 0 and a stderr-only cut
  moves it to where the stderr tail starts.
- Snap each trimmed tail forward to the next newline so the first kept line is
  whole.
- Tests: `src/test/unit/ChildRunLatestOutput.test.ts` (which stream is
  reported) and `outputRowsChildLatestEvent.test.ts` (where the marker goes for a
  stdout-only, stderr-only, and both-streams cut).
