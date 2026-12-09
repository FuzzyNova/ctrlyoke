# Changed-file list drops the file listed right after a rename

- **Found:** 2026-12-09 by bug-hunt final step (pass 5)
- **Area:** `src/utils/GitUtils.ts` (`getChangedFilesWithBinaryStatus`)
- **Resolution:** fixed in this commit

## Symptom

The hosted workspace viewer leaves files out of commit, stash, ref and
working-tree diffs. Any changed file whose numstat record comes right after a
rename is missing from the changed-file list, together with its binary/media
entry. If the skipped record is itself a rename, its path tokens are then read
as unparseable records, so that rename is lost as well.

## Steps to Reproduce

1. In a repo with `a.txt`, `b.txt` and `c.txt` committed, run
   `git mv a.txt aa.txt`, append a line to `b.txt` and `c.txt`, and stage all.
2. Call `getChangedFilesWithBinaryStatus(repo, ["diff", "--cached"])`.
3. Result: `[aa.txt (R100, from a.txt), c.txt (M)]`. `b.txt` is missing.

## Root Cause

With `--numstat -z`, git writes a rename as three NUL-separated tokens:
`"A\tD\t"`, the old path, then the new path. In the numstat branch of the token
loop (`GitUtils.ts:~1101-1102`), `pathTokenIndex` already points at the new
path when a second path is found, but the code sets
`index = pathTokenIndex` and then adds one more. The `for` loop's `index++`
then skips the next record's token.

Callers in `src/server/HostedWorkspaceViewerService.ts` (around lines 2112,
2571, 3491, 3556, 3591-3626, 3655 and 3759) all lose that file. The
working-tree paths also build `:(exclude,literal)` pathspecs for files outside
the trusted roots from this list, so a dropped file is never checked there.

## Suggested Fix

Leave `index` on the last consumed token: drop the extra
`if (secondPath) index += 1;`. Add a regression test to
`src/test/unit/GitUtils.test.ts` that stages a rename followed (in path order)
by a modified file and by a second rename, and expects all three.
