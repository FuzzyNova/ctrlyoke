# Built-in Presets Improvements

**Status:** Implemented (2026-12-10). Covers built-in **condition presets** (most of this
doc) and built-in **step presets** ([Step presets](#step-presets)). Tier 1 shipped; Tiers 2
and 3 remain a brainstorm for a future spec.

Last reviewed against code: 2026-12-10 (pass 4)

**Related:** `dev/implemented/CONDITION_PRESETS_UX_PLAN.md` (the presets UI this extends),
`dev/implemented/END_CONDITIONS.md`, `dev/implemented/PRE_CONDITION_PLAN.md`,
`dev/bugs/implemented/large-commit-reference-hides-antigravity-instruction.md` (the step that
showed the first gap)

## The ask

ctrlyoke ships exactly one built-in condition preset, `committed`. Add more built-ins that
are useful in any project, whatever its language or build tool. Start with the gap that a
real run exposed: no built-in check fails an implementation step that changed nothing.

### Motivating case: a step that did nothing still passes

A headless `antigravity-cli` fix step never saw its instruction (see the related bug),
replied that there was nothing to do, and changed nothing. Its
`endCondition: { use: committed }` passed because the tree was clean, so the step reported
`completed`.

That isn't a bug in `committed`. It is deliberately a clean-tree gate, documented in
`docs/workflows/end-conditions.md:109` and `docs/workflows/templates.md:34`. Some steps that
use it legitimately change nothing:

- every loop template's `finalStep`. A pass that queues nothing commits nothing, and that
  pass is how the loop ends;
- review, planning and bug-hunting steps that find nothing to change.

So `committed` keeps its meaning. A second preset is needed for steps that must change
something.

## Current state (verified 2026-12-06)

- `BUILT_IN_CONDITION_PRESETS` (`src/types/BuiltInConditionPresets.ts`) holds only `committed`:
  `git status --porcelain 2>&1`, `stdout isEmpty`, `maxRetries: 2`, with a finish-and-commit
  retry prompt.
- A preset is a script condition (`ConditionPreset extends ScriptProperties`,
  `CtrlYokeTypes.ts:2062`). Its fields are `usedAs` (`endCondition` / `preCondition` / `any`),
  the retry fields, `onPass`/`onFail`, and `params`, which a reference fills in as environment
  variables.
- Operators: `eq ne contains notContains gte gt lte lt matches isEmpty isNotEmpty`.
  `compareSource` is `stdout`, `stderr` or `exitCode`.
- Built-in names are reserved: see `getReservedConditionPresetNames`, and
  `schemas/settings-schema.json` rejects `committed` as a library preset name.
- Built-ins reach a workflow by being copied. `_templateMeta.conditions: [committed]`,
  `defaults.conditions` and the presets UI all write an editable copy into the workflow's
  `conditions` map.
- A condition script receives only secrets, `CTRLYOKE_WORKING_FILE` and `CTRLYOKE_VAR_*`
  (`EndConditionEvaluator.executeScript`, around line 987). **It can't tell where `HEAD` was
  when the step started**, which several candidates below need.
- Hand-written copies of common checks already exist. For example,
  `.ctrlyoke/templates/bug-drain-loop.ctrlyoke.yaml` writes its own clean-tree pre-condition
  on `finalStep`.

## Foundations (needed before most candidates)

1. **The step's starting commit.** Record `HEAD` in the step's execution directory once per
   step: after worktree setup, before the pre-condition runs. Save it in the step's
   `_runtime` in the run file (additive within the run file's `schemaVersion`), not only in
   memory, so end-condition retries, Stop and Continue, and a crash followed by Continue all
   keep the original baseline. Without that, a step that had already committed its work
   would fail `made-commits` after a resume. Expose it to both pre-conditions and end
   conditions as a new `CTRLYOKE_ENV_VARS` entry, `CTRLYOKE_STEP_START_HEAD` (in a
   pre-condition it equals the current `HEAD`; it is set there anyway so user-written
   conditions see it everywhere). Leave it unset when the directory isn't a git repository
   or has no commits. Document it, because user-written conditions can use it too.
2. **Built-in checks that work on every platform: the `ctrlyoke:` script scheme.**
   Condition scripts run through the platform's shell, so a preset that reads a param or
   `CTRLYOKE_STEP_START_HEAD` with `$VAR` won't work under `cmd` or PowerShell. Instead, a
   built-in's `script` is `ctrlyoke:<name>` (e.g. `script: ctrlyoke:made-commits`), which
   `EndConditionEvaluator` resolves to a checker it runs in-process, in TypeScript, with no
   shell or child process. See [Decision 1](#decisions).
3. **No name reservation, so no schema bump (decided 2026-12-10).** Built-in names are not
   reserved in the settings schema. A library preset with a built-in's name replaces that
   built-in (`settingsPresetLibrary`, `seedPresets`, `buildPresetRows`,
   `combinePresetLibraries`), so adding a built-in in any release never invalidates a
   settings file and never changes what an existing library entry of that name means.
   - The user who already had a library preset named, say, `made-commits` keeps getting
     theirs; the settings card shows it as an editable library row in the built-in's
     place, and deleting it brings the built-in back.
   - The dashboard still won't create a new library entry under a built-in's name (the
     settings cards and the Save as preset dialog refuse it), so the replacement only
     happens for entries written by hand or that predate the built-in.
   - A workflow's own `conditions` map using a built-in name is unchanged: the workflow's
     preset wins, as it does for `committed` today.
   - Renaming or removing a built-in after a release is still breaking:
     `_templateMeta.conditions` fails on an unknown name and `defaults.conditions` skips
     it. See "Changing the schemas" in `CONTRIBUTING.md`.

## Candidates (brainstorm)

Every candidate assumes only git, which every ctrlyoke loop already depends on. Nothing
here assumes npm, a test runner or a particular language. "Start" means
`CTRLYOKE_STEP_START_HEAD`.

### Tier 1: fixes real gaps seen in ctrlyoke's own loops

| Name                  | usedAs       | Check                                                                                                                  | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `made-commits`        | endCondition | Tree clean **and** `HEAD` ≠ start                                                                                      | The motivating case. Fix and implementation steps and lanes use it. It checks everything `committed` does plus "HEAD moved", because a step has only one end condition, so it can replace `committed` on those steps without losing the clean-tree check. The retry prompt says no commit was made and asks the agent to finish and commit; if it believes nothing is needed, it explains why in its reply. That explanation is for a human reading the failed step; it never makes the step pass (see [Decision 4](#decisions)). |
| `clean-tree`          | preCondition | `git status --porcelain` empty, `onFail: stopWorkflow`                                                                 | Replaces the hand-written gate on every loop's `finalStep` and makes sure a step starts from a known state. `committed` stays an end condition only: its retry prompt is what makes it useful in long workflows, and a pre-condition has no agent turn to retry.                                                                                                                                                                                                                                                                  |
| `no-git-operation`    | preCondition | None of `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD` or `rebase-merge/` in `git rev-parse --git-dir` | A step started in the middle of a rebase or merge commits into a half-finished operation. That failure is hard to notice and painful to undo.                                                                                                                                                                                                                                                                                                                                                                                     |
| `no-conflict-markers` | endCondition | `git diff --check <start>` reports no conflict markers in what the step touched                                        | Agents that merge or rebase sometimes commit `<<<<<<<` markers. `--check` also flags whitespace errors, so filter its output to conflict markers or make whitespace opt-in.                                                                                                                                                                                                                                                                                                                                                       |

Every Tier 1 check is a `ctrlyoke:` checker (Foundation 2). Like `committed`'s
`git status --porcelain`, a checker prints nothing on pass and a short reason on fail, so the
presets use `compareSource: stdout` and `operator: isEmpty`, and `$endCondition:stdout` in a
retry prompt shows the reason.

### Tier 2: guardrails that take a param

| Name (working)           | usedAs       | Params          | Check                                                                                                                                                                                                                                                                                                            |
| ------------------------ | ------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `on-branch`              | preCondition | `BRANCH`        | The current branch equals `BRANCH`, which catches a step about to commit to the wrong branch or a detached HEAD.                                                                                                                                                                                                 |
| `changes-within-paths`   | endCondition | `PATHS` (globs) | Every file changed since start matches `PATHS`. Use it for lanes and for steps told to touch only docs or only one package.                                                                                                                                                                                      |
| `max-diff-size`          | endCondition | `MAX_LINES`     | Lines added plus deleted since start ≤ `MAX_LINES`. Catches a runaway rewrite or a reformat of the whole repo.                                                                                                                                                                                                   |
| `commit-message-matches` | endCondition | `PATTERN`       | Every commit subject since start (`git log <start>..HEAD --format=%s`) matches `PATTERN`, e.g. conventional commits. The retry prompt asks for `git commit --amend` or a reword only of the step's own commits.                                                                                                  |
| `file-exists`            | any          | `PATH`          | Pre-condition: an input the step needs exists, such as a plan doc. End condition: the step produced it.                                                                                                                                                                                                          |
| `file-changed`           | endCondition | `PATH`          | The step changed `PATH` since start, for example "update the plan doc" or "add a CHANGELOG entry".                                                                                                                                                                                                               |
| `command-succeeds`       | any          | `COMMAND`       | Runs the project's own gate (`npm test`, `cargo test`, `make check`) with a polished retry prompt that includes the tail of stdout and stderr. The preset is project-agnostic; only the param is project-specific. It is mainly a well-written retry prompt, so weigh it against simply documenting the pattern. |

### Tier 3: worth discussing, probably not built-ins

- **`up-to-date-with-upstream`** (pre-condition: `HEAD` isn't behind `@{u}`). It needs a
  `git fetch`, which means network, credentials and slowness inside a condition. Probably
  better as a documented recipe.
- **Usage or quota headroom** (pre-condition: the harness has quota left before an expensive
  step). ctrlyoke already tracks usage, but a script can't see it. This would be a native
  check type, not a script preset, so it belongs in its own plan if wanted.
- **No new TODO/FIXME lines in the step's diff.** Easy to write, but noisy and a matter of
  taste. Leave it to user libraries.
- **Secret scanning.** It needs a tool such as gitleaks, so it isn't project-agnostic.
  Document it as a library preset recipe instead.

## Step presets

### Current built-ins (2026-12-10)

`BUILT_IN_STEP_PRESETS` (`src/types/BuiltInStepPresets.ts`) holds five presets. Each tells
the agent to commit, so each carries the built-in `committed` condition preset in its own
`conditions` map and sets `endCondition: { use: committed }`. Inserting one copies
`committed` into the workflow unless the workflow already defines that name, in which case
the workflow's own `committed` is used.

| Name             | Params                    | Prompt (summary)                                                                     |
| ---------------- | ------------------------- | ------------------------------------------------------------------------------------ |
| `fix-tests`      | none                      | Run the project's tests, fix every failure, commit.                                  |
| `fix-lint`       | none                      | Run the formatter, then the linter; fix every lint error, commit.                    |
| `merge-branch`   | `branch` (default `main`) | Merge `{branch}`, resolve every conflict, run the tests, fix breakage, commit merge. |
| `fix-build`      | none                      | Run the build or type check, fix every error, commit.                                |
| `review-changes` | `base` (default `main`)   | Review the changes since `{base}` for bugs, fix them, keep tests passing, commit.    |

They use `committed`, not `made-commits`: each can legitimately change nothing
(the tests already pass, lint is already clean, the merge is a no-op, the review finds nothing).

Renaming or removing a built-in step preset after a release is breaking:
`_templateMeta.stepPresets` fails on an unknown name and `defaults.stepPresets` skips it
with a warning.

### Not built-ins

- Changelog and docs updates: how they work differs per project. Use the workflow's own map
  or the user library.
- An `integrate-lanes` step (merge every lane whose `mergeOutcome` was `conflict`,
  `blocked` or `abort-failed`, then run the gate): it relies on the ctrlyoke MCP tools and the
  orchestrator's conventions. It belongs in the loop templates' own `stepPresets`.
- Worktree presets: `isolated` and `merge-back` cover both managed modes. `setup` is
  project-specific, which is why the Spec-Driven Loop declares its own `lane` preset.

## Rollout

1. Add the foundations: the starting commit in `_runtime` and `CTRLYOKE_STEP_START_HEAD`, and
   the `ctrlyoke:` checker scheme. No name reservation is needed (Foundation 3).
2. Add the Tier 1 presets.
3. Have the orchestrator use them. In `src/templates/agents/workflow-orchestrator.agent.md`,
   attach `made-commits` to implementation and fix steps and to lanes, and keep
   `committed` for steps that may legitimately change nothing (review, planning, bug
   hunting, and loop final steps). Use `clean-tree` for every loop's start-of-run check
   (and start-of-pass check, in the loops whose `finalStep` already had one). Add both to `_templateMeta.conditions` in the loop templates under
   `src/templates/workflows/`, and to this repo's own copies in `.ctrlyoke/templates/`.
   Revisit `LANE_COMMIT_PRESET_NAME` and `formatUngatedAppendedStepsWarning` in
   `McpConditionPresetResolver.ts`.
4. Add Tier 2 presets one at a time, as real workflows ask for them.
5. Docs: `docs/workflows/end-conditions.md` (each preset, the `ctrlyoke:` scheme and the new
   environment variable), `docs/workflows/templates.md:34-35`, and the script-steps page's
   list of environment variables. `CHANGELOG.md`: **Added** for the presets, the scheme and
   the variable; for the templates and the orchestrator, **Changed** if the loop templates'
   use of `committed` has shipped in a tagged release by then, otherwise rewrite their
   existing **Added** entries (see "Changelog entries" in `CONTRIBUTING.md`).

## Decisions

Decided with Nathan on 2026-12-10.

1. **Script form: the `ctrlyoke:` scheme, run in-process, with no version.**
   - `script: ctrlyoke:<name>` names a checker that `EndConditionEvaluator` runs itself, in
     TypeScript. No shell and no child process, so `cmd`/PowerShell quoting can't break it,
     and params and `CTRLYOKE_STEP_START_HEAD` are read directly instead of through `$VAR`.
     It runs wherever the evaluator does: the extension, the CLI and the hosted server.
   - The prefix can't clash with a user script: a colon isn't allowed in a Windows file
     name, and `ctrlyoke:made-commits` isn't a valid command name in any shell.
   - A checker's meaning is a fixed contract tied to its name. Bug fixes reach every copied
     preset, which is the point of the scheme; a change in meaning ships under a new name.
     So the scheme carries no version.
   - An unknown `ctrlyoke:` name is an error, reported when the workflow loads (warning) and
     as an internal error when the condition runs, like a missing preset.
   - `committed` stays a plain `git status --porcelain` command; users already have copies.
   - Rejected: (b) `node -e` inline, because quoting it through every shell is
     error-prone; (c) per-shell variants, because each check would need three copies.
2. **Pre-conditions see the starting commit too.** `CTRLYOKE_STEP_START_HEAD` is set for
   pre-conditions and end conditions alike, so user-written conditions find it everywhere.
   It is recorded once per step, after worktree setup and before the pre-condition, and
   saved in the step's `_runtime` so retries, Stop and Continue, and crash recovery keep the
   original baseline (Foundation 1).
3. **Names: `made-commits`, `clean-tree`, `no-git-operation`, `no-conflict-markers`.**
   - `made-commits` over `committed-changes`: shorter to write by hand, reads as a sentence
     in `endCondition: { use: made-commits }`, and is harder to confuse with `committed`.
     It also requires a clean tree (see the Tier 1 table).
   - A separate `clean-tree` pre-condition rather than making `committed` usable as `any`.
     `committed`'s retry prompt only makes sense after an agent turn, and it is the reason
     `committed` is valuable in long workflows, so it stays an end condition.
   - `no-git-operation` over `no-git-operation-in-progress`, for length.
4. **No escape hatch for "nothing needed".** The motivating case was an agent saying there
   was nothing to do when it never saw its instruction; any way for the agent to declare
   "no change needed" would have let that run pass.
   - The orchestrator decides: it attaches `made-commits` only to steps whose job is to
     change code (fixes, implementation, lanes), and `committed` to steps that may
     legitimately change nothing.
   - When retries run out, the step fails. For a lane, the parent orchestrator sees the
     failed lane and decides what to do next.
   - The retry prompt still asks the agent to explain in its reply if it believes nothing is
     needed. The explanation is in the failed step's output for a human; it never passes
     the step.

## Testing

- Evaluator: the starting commit is recorded once, after worktree setup; it survives an
  end-condition retry, and Continue of a step that failed the run, because it is read back
  from `_runtime` (a step the user stopped is marked cancelled and Continue moves past it,
  so it never reads its baseline again); it
  is unset outside a repository and in an empty one; pre-conditions and end conditions both
  receive it.
- Scheme: a `ctrlyoke:` script runs in-process with no shell; an unknown name warns at load
  and errors at run time; a user script that isn't `ctrlyoke:` is unaffected.
- Each preset: pass and fail cases in a scratch repository, through the in-process checker,
  so the same test covers Windows. `made-commits` fails on a clean tree with no new commit,
  on new commits with a dirty tree, and passes on new commits with a clean tree.
- Seeding: `_templateMeta.conditions` and `defaults.conditions` copy the new built-ins.
- Library replacement: a library preset already named like a new built-in keeps resolving
  to the library's copy (seeding, pickers, settings cards).
- Orchestrator guidance: the MCP warning text names the right preset for steps that aren't
  gated.

## Progress

### Done

- **Round 1 (reviewed 2026-12-10, pass 2):** Rollout steps 1, 2 and 5 (docs) for the
  condition presets.
  - Foundation 1, ~2bd936394: `_runtime.stepStartHead` (`StepLifecycleRuntime`), recorded
    by `WorkflowExecutor.ensureStepStartHead` before the pre-condition loop and before a
    script step's attempts, and passed to pre-conditions, end conditions and script steps
    as `CTRLYOKE_STEP_START_HEAD`.
  - Foundation 2, ~8fc48c090: `src/core/conditions/BuiltInCheckers.ts` (registry, parser,
    `describeCheckerProblem`), in-process dispatch in `EndConditionEvaluator.runChecker`,
    the `unknown-built-in-check` load warning in `PromptFileParser`. Interactive script
    steps whose script is `ctrlyoke:` run headless.
  - Tier 1, ~aa29df16c: `src/core/conditions/GitConditionCheckers.ts` and the four presets
    in `BUILT_IN_CONDITION_PRESETS`. Seeding, pickers, settings cards and library
    replacement needed no per-name code.
  - Docs and CHANGELOG, ~f93bfe2df.
  - Review fixes, ~c4defe440: the checker timeout race used a `"timeout"` literal
    (`find-hardcoded-strings` failed); the docs wrongly said a malformed `ctrlyoke:`
    script runs as an ordinary script; five UI tests and one schema test still assumed
    `committed` was the only built-in; diagnostics added to a sub-workflow continue test
    that failed once under the full run and did not reproduce in 5 isolated runs under
    load.

- **Round 2 (reviewed 2026-12-10, pass 3):** Rollout step 3, the step presets, and the
  round 1 test gaps.
  - Orchestrator, ~21c75e7ae: `LANE_RECOMMENDED_PRESET_NAMES` in
    `McpConditionPresetResolver.ts` recommends `made-commits`, then `committed`; the
    orchestrator agent picks the end condition by what the step must do.
  - Loop templates, ~3755e78af: every loop declares `[committed, made-commits, clean-tree]`,
    its start check is `{ use: clean-tree }`, and its prompts and comments point
    code-changing steps and lanes at `made-commits`; `docs/workflows/templates.md`.
  - Tests, ~e85382eb9: `stepStartHead.integration.test.ts` covers Continue of a failed
    step after HEAD moved, and each `finalStep` pass recording its own.
  - Step presets `fix-build` and `review-changes`, ~d789d0189.
  - Review fixes, ~160aa4f18: the new step presets folded into the unreleased step preset
    **Added** entry instead of a separate one; the unreleased Large Spec Loop removed from
    the loops' **Changed** entry and its own **Added** entry corrected; a dashboard test
    (`WorkflowPropertiesPanelPresetLibraryCopy.test.tsx`) whose `/Review changes/` query
    also matched the new `review-changes` description.

- **Round 3 (reviewed 2026-12-10, pass 4):** the last gaps from the pass 3 audit.
  - Library replacement, ~7cde26095: a library `made-commits` appears once in
    `ConditionSourceSelect` as the library's row, and once in the Condition Presets
    settings card, in the built-in's slot, as an editable and deletable row.
  - Worktree baseline, ~5daa8268f: a managed-worktree step whose `setup` commits records
    the worktree's post-setup `HEAD`, and both conditions receive it.
  - Final-step-only investigation, ~c988fae99: a test-harness quirk, not a bug. A
    workflow with no `steps` key is read as the single-step shorthand and fails
    validation; the CLI and dashboard report that loudly, but the test helper's
    `loadPromptFile` only toasts. The helper's doc comment now says to author
    `steps: []`.
  - Review fix (pass 4): the CHANGELOG entry for the loop templates said all four
    loops run `clean-tree` at every pass; only Bug Hunt and Bug Drain do.

### Complete (2026-12-10, pass 4)

Every Foundation, Tier 1 preset, Rollout step 1, 2, 3 and 5, Decision and Testing
bullet is implemented and covered (pass 3 audited them requirement by requirement;
round 3 closed the gaps it found). Rollout step 4 (Tier 2) waits for real workflows to
ask for it and is not part of this spec; file a new spec when one does. The open
question below moved to `dev/bugs/backlog/condition-picker-manage-presets-entry-never-shown.md`.

### Decisions

Made by the orchestrator where the spec was silent (2026-12-10):

- **Runtime field name:** `_runtime.stepStartHead` (full 40-char SHA), on the step's own
  runtime block; a `finalStep` pass records its own. It is cleared with the rest of
  `_runtime` when a step is reset to run again from scratch, and is never re-recorded
  while it is set (retries, Stop and Continue, crash recovery).
- **Where the variable is set:** every script ctrlyoke runs for that step: its
  pre-condition, its end condition, and a `type: script` step's own script. It is the
  same baseline in all three.
- **No starting commit** (not a repository, or no commits yet): the variable is unset.
  `made-commits` then passes only if the tree is clean and the repository now has a
  `HEAD`; outside a repository every Tier 1 checker fails with a reason saying so.
  `no-conflict-markers` without a baseline checks the whole tree against the empty tree.
- **`no-conflict-markers` reports conflict markers only.** It filters
  `git diff --check` output to the "leftover conflict marker" lines and ignores
  whitespace errors; there is no whitespace option (no params keeps it simple to use).
- **Checker contract:** a checker gets `{ cwd, startHead?, params, env }` and returns
  `{ stdout, stderr, exitCode }`, so `$endCondition:stdout` and every operator work as
  they do for a shell script.
- **`review-changes` (step preset), when it is built:** it fixes what it finds and is
  gated by `committed`, as the candidates table says.
- **`finalStep` passes share one `_runtime`** (found in round 1). `stepStartHead` is
  cleared when a pass finishes without failing, so the next pass records its own; a
  failed pass keeps it for Continue.
- **Any `ctrlyoke:` script is a built-in check.** A name must match
  `^[a-z][a-z0-9-]*$` and be the whole trimmed script; anything else after the prefix is
  reported as an invalid reference (load warning, run-time internal error), never run
  as a shell command.
- **A checker's `params` are the condition's `env`** (preset params are merged into `env`
  by `resolveConditionPreset`); its `env` is what ctrlyoke adds for a script
  (`CTRLYOKE_VAR_*`, secrets, working file, start commit), not the host's `process.env`.
- **`no-conflict-markers` compares the working tree** with the start commit, so it also
  sees uncommitted edits to tracked files, but not untracked files.
- **`clean-tree` on `finalStep` (pass 3).** Rollout step 3 said "every loop
  `finalStep`". Spec-Driven and Feature-Driven Loop check only at the start of the run:
  their `finalStep` reviews what the queued steps left and commits it under `committed`,
  so a start-of-pass `clean-tree` would stop the loop on exactly the leftovers the
  review is there to fix. Large Spec Loop and the bug loops, which already checked at
  every pass, keep that check as `clean-tree`. Rollout step 3 now says so.
- **"Survives Stop then Continue" (pass 3).** A user Stop marks the running step
  cancelled and Continue moves past it, so the baseline only matters when Continue
  re-runs a step that failed the run. The Testing section now says so; the round 2 test
  covers that case. Crash then Continue is not separately tested: it reads the same
  `_runtime` field.
- **Open question for Nathan: the "Manage presets…" entry in condition pickers.**
  `ConditionSourceSelect` shows it only when no preset fits the field. Built-ins now fit
  both the pre-condition (`clean-tree`, `no-git-operation`) and the end condition, so at
  the workflow properties panel and step drawer the entry never appears any more. Should
  it always be offered? Left as is until you decide; nothing else depends on it.
  Tracked as `dev/bugs/backlog/condition-picker-manage-presets-entry-never-shown.md`.
