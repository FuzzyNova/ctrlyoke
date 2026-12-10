# Run import patch writes outside the workspace through a plain diff section

- **Found:** 2026-12-09 by bug-hunt final step (pass 6)
- **Area:** `src/core/orchestration/RunChangesPlacer.ts`
- **Resolution:** fixed in this commit

## Symptom

Importing a run bundle (`ctrlyoke import <bundleDir>` or the dashboard's
**Import**, with or without continue) applies the bundle's `changes.patch` to
the checkout. A crafted patch can create files outside the workspace when the
checkout contains a git-ignored symlink to a directory elsewhere, such as a
symlinked `.venv`, `data/` or `node_modules`. The file stays behind after the
import's rollback, because `git clean -fd` doesn't follow the symlink.

A bundle can come from someone else, so its patch is untrusted input. The
SHA-256 check doesn't help, because the expected hash is in the bundle too.

## Steps to Reproduce

1. Create a repo with a committed `.gitignore` containing `link`, a committed
   `a.txt`, and an untracked symlink `link -> /tmp/outside`. `git status` is
   clean, so the "checkout must be clean" check passes.
2. Call `new RunChangesPlacer().place({ target: "checkout", worktreeMode: "none", patchPath, baseCommit: HEAD, ... })`
   with this patch:

   ```diff
   diff --git a/a.txt b/a.txt
   index df967b9..0000000 100644
   --- a/a.txt
   +++ b/a.txt
   @@ -1 +1 @@
   -base
   +changed
   --- /dev/null
   +++ b/link/evil.txt
   @@ -0,0 +1 @@
   +escaped
   ```

3. The result is `applied: true`, and `/tmp/outside/evil.txt` exists.
   The same file sent as its own `diff --git a/link/evil.txt` section is
   rejected with "Patch path resolves outside the target workspace".

## Root Cause

`validatePatchPaths` (`RunChangesPlacer.ts`, around line 247) sets
`hasGitDiffHeaders` when any line starts with `diff --git `. When it is set, a
`--- ` line no longer starts a file header, so after the first hunk's `@@`
clears `inFileHeader`, every later plain `--- ` / `+++ ` section goes
unchecked until the next `diff --git` line. `git apply` accepts a patch that
mixes git-style and plain sections. Git's own check for paths beyond a symlink
consults the index only with `--index`, not the files on disk, so it doesn't
stop the write.

## Suggested Fix

Validate the paths git will actually touch, not a re-parse of the patch: run
`git apply --numstat -z` (plus `--summary` for renames and copies) on the
patch file in the target root, and check every returned path with the
existing realpath containment check. As a second layer, treat any `--- `,
`+++ `, `rename`/`copy` header that appears outside a hunk as a file header,
whether or not the patch has `diff --git` lines. Consider rejecting patches
that create symlinks (`new file mode 120000`).

Tests go in `src/test/unit/RunChangesPlacer.test.ts`.
