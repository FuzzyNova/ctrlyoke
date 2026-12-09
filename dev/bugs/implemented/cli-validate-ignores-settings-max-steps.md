# `ctrlyoke validate` ignores the `queue.maxSteps` setting and misses `step-limit-exceeded`

- **Found:** 2026-12-09 by Claude (bug-hunt final step, CLI review subagent)
- **Area:** `src/cli.ts` (`validateCommand`)
- **Resolution:** fixed in this commit

## Symptom

`docs/cli/ctrlyoke.md` (the Workflow warnings table) says `validate` warns
`step-limit-exceeded` when the steps exceed "the workflow's or the settings
limit", and that `run` will then exit `6`. With the limit set in settings
instead of the workflow, `validate` reports no warning, but `run` refuses the
workflow.

## Steps to Reproduce

1. In a scratch directory, create `.ctrlyoke/settings.json` containing
   `{"queue":{"maxSteps":1}}`.
2. Create `wf.ctrlyoke.yaml` with two script steps and no `maxSteps`.
3. `ctrlyoke validate wf.ctrlyoke.yaml --json` prints `"success":true,"warnings":[]`
   and exits 0.
4. `ctrlyoke run wf.ctrlyoke.yaml -q` prints `Error: Step limit reached: this run
   has 2/1 steps (setting queue.maxSteps: 1).` and exits 6.
   `run --dry-run` also reports `Step count 2 exceeds limit 1`.

## Root Cause

`validateCommand` passes `globalMaxSteps: ConfigurationUtils.getGlobalMaxSteps()`
(`src/cli.ts` ~2696). The user and workspace config backends are attached only
later (`configService.setUserBackend` / `setWorkspaceBackend` / `setCliOverlay`,
~2810), and only on the `--harness` / `--all-installed-harnesses` path. So the
step validation always reads the built-in default. The workflow-level half of
this was fixed in `dev/bugs/implemented/max-steps-not-enforced-for-authored-steps.md`.

## Suggested Fix

Attach the user and workspace backends (plus an empty CLI overlay) at the start
of `validateCommand`, before `validateWorkflowSteps`, and drop the later
duplicate. Attaching them only reads settings and creates no `.ctrlyoke/` folder;
confirm that. Add a test that puts a cap in workspace settings and expects the
warning.
