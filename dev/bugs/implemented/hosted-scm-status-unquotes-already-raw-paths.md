# Hosted SCM status un-quotes raw `-z` paths, so Discard can hit the wrong file

- **Found:** 2026-12-09 by the bug-hunt workflow final step (claude-cli)
- **Area:** `src/server/HostedWorkspaceViewerService.ts` (`getRepoStatus` / the status parser around lines 1834–1880), `src/utils/GitPath.ts`
- **Resolution:** fixed in this commit

## Symptom

In the hosted workspace viewer's source-control pane, a changed file whose name
begins and ends with a double quote is listed under a different name. For example,
an untracked file literally named `"x"` is listed as `x`. If the repo also has a
real tracked file `x` with uncommitted edits, the pane shows two `x` rows, and
clicking **Discard** on the untracked one runs `git restore x`. That throws away
the user's edits to the real `x` and leaves `"x"` in place.

The same decoding also mangles any raw name that git would have C-quoted. For
example, `ab\\c` (a name containing backslashes) loses characters.

## Steps to Reproduce

Confirmed with git 2.47 and the compiled `out/utils/GitPath.js`:

```sh
git init r && cd r
echo base > x && git add x && git commit -qm base
echo changed > x            # uncommitted edit to x
echo junk > '"x"'           # untracked file named "x", quotes included
git -c core.quotepath=false status --porcelain=v1 -z | tr '\0' '\n'
#  M x
# ?? "x"
```

`decodeGitPath('"x"')` returns `x`. So `getStatus()` reports both entries with
path `x`, the untracked one with kind `untracked`. `discardFile("x")` then looks
up the status entry by path with `status.files.find(...)`, finds the modified `x`
first, and runs `git restore --worktree -- x`.

## Root Cause

`getRepoStatus` runs `git status --porcelain=v1 -z`. With `-z`, git never C-quotes
paths: every name is emitted verbatim. The fix for
`dev/bugs/implemented/hosted-scm-status-keeps-git-quoted-paths.md` (`38b92f25e`)
switched to `-z` but kept `decodeGitPath(...)` on `entry.path` and
`entry.originalPath` (`HostedWorkspaceViewerService.ts:1840` and `:1874`). That
call treats any raw name that starts and ends with `"` as a C-quoted string and
decodes it. Those are the only places that pass `-z` output to `decodeGitPath`.

Separately, `decodeGitPath` encodes a quoted path one UTF-16 code unit at a time
(`Buffer.from(character)` per index). This splits astral characters such as emoji
into two replacement characters, so `"say \"hi\" 😀.txt"` decodes to
`say "hi" ��.txt`. It only matters for quoted input that contains raw astral
characters, for example a run bundle's `changes.patch` read by
`RunChangesPlacer.validatePatchPaths`.

## Suggested Fix

- Drop `decodeGitPath` from both `-z` status paths in
  `HostedWorkspaceViewerService.ts`, and use `entry.path` / `entry.originalPath`
  as they are.
- In `src/utils/GitPath.ts`, iterate unescaped text by code point instead of by
  UTF-16 unit (`for (const character of …)` over the unescaped runs, or append
  whole unescaped substrings), so astral characters survive.
- Tests:
  - `src/test/unit/HostedWorkspaceViewerService.test.ts`: a temp repo with a
    modified tracked `x` and an untracked `"x"`. Assert that `getStatus()`
    reports `"x"` verbatim, and that discarding it deletes `"x"` and leaves
    `x`'s edit intact.
  - Add a small `src/test/unit/GitPath.test.ts`, since there is none today,
    covering octal UTF-8, simple escapes, an unquoted passthrough, and a quoted
    path with a raw emoji.
