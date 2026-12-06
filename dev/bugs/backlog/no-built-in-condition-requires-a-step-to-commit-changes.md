# No built-in end condition fails a step that made no changes

- **Found:** 2026-12-06 by the backlog review, from the Antigravity step in `large-commit-reference-hides-antigravity-instruction.md`
- **Area:** `src/types/BuiltInConditionPresets.ts`, `src/core/EndConditionEvaluator.ts`, `src/templates/agents/workflow-orchestrator.agent.md`, `src/templates/workflows/*-loop.ctrlyoke.yaml`
- **Severity:** medium

## Symptom

A headless `antigravity-cli` fix step never saw its instruction. It replied "your message has
no instruction, so I haven't done anything" and changed nothing. Its
`endCondition: { use: committed }` passed because the working tree was clean, so the step
reported `completed`. The loop's orchestrator saw a completed fix step that did nothing.

An implementation step can always fail this way: the agent gives up, misreads the prompt, or
decides there is nothing to do. ctrlyoke has no built-in check that catches it.

## Root Cause

This is not a bug in `committed`. That preset is deliberately a clean-tree gate
(`git status --porcelain` must be empty), and the docs describe it that way:
`docs/workflows/end-conditions.md:109` ("checks for a clean Git working tree") and
`docs/workflows/templates.md:34`. Steps that legitimately change nothing depend on that
meaning:

- every loop template's `finalStep` (for example `bug-drain-loop`'s `drain-backlog`). A pass
  that finds nothing left and queues nothing commits nothing, and that pass is how the loop
  ends;
- review, planning and bug-hunting steps that find nothing to change (`templates.md:34`).

So making `committed` mean "made and committed changes" would break those steps. What's
missing is a second built-in check for implementation steps. Today a condition script can't
build one, because it doesn't know where HEAD was when the step started. `executeScript`
(`EndConditionEvaluator.ts`, around line 987) passes only secrets,
`CTRLYOKE_WORKING_FILE` and `CTRLYOKE_VAR_*`. `committed` is the only built-in preset.

## Suggested Fix

1. **Record the step's starting commit.** When a step's first attempt starts, record `HEAD`
   in its execution directory. Keep that value across end-condition retries, which resume the
   same step. Pass it to condition scripts as a new `CTRLYOKE_ENV_VARS` entry, e.g.
   `CTRLYOKE_STEP_START_HEAD`. Leave it unset when the directory isn't a git repository or
   has no commits yet.
2. **Add a built-in preset**, e.g. `committed-changes`, next to `committed` in
   `BUILT_IN_CONDITION_PRESETS`. It passes only when the tree is clean **and** `HEAD` differs
   from the starting commit. Write its script so it works on Windows too. A shell one-liner
   that expands `$VAR` won't work under `cmd`/PowerShell, so use a small bundled Node script
   or another cross-platform form. Its retry prompt should say no commit was made, ask the
   agent to finish and commit, and tell it to explain in its reply if the work genuinely
   isn't needed.
3. **Use it where a step must change something:**
   - `workflow-orchestrator.agent.md`: attach `committed-changes` to implementation and fix
     steps (and lanes), and keep `committed` for steps that may legitimately change nothing;
   - add it to `_templateMeta.conditions` in the loop templates under
     `src/templates/workflows/`;
   - update `formatUngatedAppendedStepsWarning`/`LANE_COMMIT_PRESET_NAME` in
     `McpConditionPresetResolver.ts` if they should recommend the new preset;
   - make the same changes to this repo's own copies in `.ctrlyoke/templates/`.
   - Keep `committed` on every `finalStep`.
4. **Compatibility.** Built-in names are reserved (`getReservedConditionPresetNames`, and
   `schemas/settings-schema.json` rejects `committed` as a library preset name). Reserving
   another name narrows the settings schema, so this needs `npm run schema:bump` and a
   migration in `src/utils/FormatMigrations.ts` for a user library preset that already uses
   the name (see "Changing the schemas" in `CONTRIBUTING.md`). Check how a workflow-level
   `conditions` entry with that name is treated too: today the workflow's own preset wins.
5. Update the docs: `docs/workflows/end-conditions.md` (the preset and the new environment
   variable), `docs/workflows/templates.md:34-35`, and the script-steps page if it lists
   condition-script environment variables. Add an **Added** entry to `CHANGELOG.md`, plus a
   **Changed** entry for the templates and the orchestrator's new behavior.

Tests: the evaluator passes the starting commit through a retry. The new preset fails when
there is no new commit, fails on a dirty tree, and passes after a commit. Preset seeding
covers the new built-in, and the migration has a fixture.
