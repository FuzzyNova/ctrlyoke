# Run import rejects a patch that touches a file with a non-ASCII name

- **Found:** 2026-12-09 by bug-hunt final step (pass 6)
- **Area:** `src/core/orchestration/RunChangesPlacer.ts`
- **Resolution:** fixed in this commit

## Symptom

If an exported run changed a file whose name has a non-ASCII character, such
as `café.txt`, importing it never applies its changes. The import is always
view-only, with the warning "Workspace changes were not applied; the imported
run is view-only. The changes patch contains an invalid quoted path." `git
apply --check` accepts the same patch.

## Steps to Reproduce

1. In a repo, create and commit an unrelated file, then make a patch that adds
   `café.txt`. With git's default `core.quotePath=true`, the header reads
   `diff --git "a/caf\303\251.txt" "b/caf\303\251.txt"`.
2. Call `RunChangesPlacer.place({ target: "checkout", ... })` with that patch.
3. The result is `applied: false, canContinue: false` with the
   invalid-quoted-path warning.

## Root Cause

`decodePatchPath` (`RunChangesPlacer.ts`, around line 371) decodes a quoted
path with `JSON.parse`. Git quotes with C-style escapes: octal bytes
(`\303\251`), and also `\a`, `\v` and others. `JSON.parse` rejects those, so
the path check throws and `place()` turns the import view-only.

## Suggested Fix

Move the git path unquoting helper `decodeGitPath` out of
`src/server/HostedWorkspaceViewerService.ts` (around line 339) into
`src/utils/` and use it in both places. It already decodes octal escapes as
UTF-8 bytes. Add a quoted-path case to `src/test/unit/RunChangesPlacer.test.ts`.
