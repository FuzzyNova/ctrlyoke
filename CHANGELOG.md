# Changelog

All notable changes to ctrlyoke will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add a worktree preset library in `worktreePresets` and seed new workflows with `defaults.worktreePresets`, using the **Worktree presets** card under **Settings > Workflow Defaults > Harness**. `defaults.worktree` can also name a built-in or library preset (`{ use: name }`), resolved when a run starts; an unknown name fails the run before any step, and Dry Run reports it as a blocker. Workflow Properties offers **Set as Default** for a preset the settings library or built-ins hold unchanged, and a preset settings seed into a workflow's `worktreePresets` resolves for its inline child workflows. The Worktree presets section in Workflow Properties lists the built-in and library presets with an include checkbox, **Save to library**, a **Differs from** badge with **Reset**, **Open library**, and **Reset all to defaults** reseeding.
- A workflow's `worktree` can name a preset from its `worktreePresets` with `{ use: "<name>" }`, on the workflow root or an inline sub-workflow's root, so a workflow or child can run in the same worktree a preset describes without copying its fields. The name is resolved when the worktree is prepared: an inline child's reference uses the `worktreePresets` of the workflow that contains it, and a file child's uses its own file's. An undefined name warns when the file loads and shows as a blocker in Dry Run; the run, or the sub-workflow step, fails before it starts instead of using your working checkout. Sub-workflow cards and step badges show the worktree and branch a referenced preset describes, and flag a missing preset. In Workflow Properties > Worktree, the selector lists the presets available to the workflow (or, inside an inline sub-workflow, to the workflow that contains it) and choosing one writes the reference and shows a read-only summary with **Customize** to copy it into an editable worktree.
- Two built-in worktree presets, `isolated` (a fresh branch left for review) and `merge-back` (a fresh branch merged back when it ends), can be copied into new workflows with `_templateMeta.worktreePresets`; a template's own preset of the same name wins, and an unknown name fails when the workflow is created.
- A workflow's `worktreePresets` can hold named worktrees as well as managed ones. MCP lanes can use a named preset for sequential work in one long-lived branch, which ctrlyoke never merges; `workflow_status` reports each preset's `mode` and named `branch`, and `append_step` refuses two named lanes on one branch in a parallel group, or a lane on the run's own named branch.
- **Extract to file…** and **Inline a copy** never leave a worktree preset reference dangling. Extracting an inline workflow whose `worktree` is `{ "use": "<name>" }` copies the containing workflow's preset into the new file's `worktreePresets` and keeps the reference, or writes the preset's config instead when the file already has a different preset of that name; copying a file into an inline workflow writes the preset's config into its `worktree`.
- Workflow Properties has a **Worktree presets** section (on the Harness page, under Worktree) to add, edit, rename and remove the workflow's worktree presets, managed or named, with each row's use count, a note on what sharing a named worktree means, and warnings when a named preset's branch collides with the workflow's own worktree or another preset. **Edit preset** on a reference and the **No worktree presets** hint open it. A multi-step inline workflow edits its own presets; a single-step inline workflow can't declare any, so the section is hidden there.
- Settings can store a condition preset library and select presets to seed new runs and drafts. **Settings > Workflow Defaults > Validation** has a **Condition Presets** card to add, edit, rename and delete library presets, duplicate the built-in `committed`, and check the presets new workflows start with; a checked name that no longer exists is flagged and can be removed.
- Workflow Properties has a **Condition presets** section (on the Validation page) to add, edit, rename and remove the workflow's presets, and to copy built-in and library presets in or out with a checkbox on each row; a differing copy can be reset to its source, and workflow-only presets can be saved to the User or Workspace library; **Edit preset** on a reference opens its row there. Resetting to defaults restores seeded presets while preserving referenced workflow presets.
- The script step editor's Source select and the workflow and step properties editors' Pre-Condition and End Condition selects list the workflow's condition presets that fit the field. Choosing one writes a `{ use: name }` reference and shows the preset read-only with its params and, for an end condition, retry overrides; **Customize** turns it into a custom condition, and a missing or non-fitting preset shows a warning. A multi-step selection can be given a preset too.
- MCP agents can queue script steps from workflow condition presets marked `usedAs: any`, including alongside prompts and in parallel groups.
- Templates can copy the built-in `committed` condition preset into new workflows with `_templateMeta.conditions`, and references to a preset listed there resolve when the raw template file is checked.
- Template variables can set `allowEmpty: true` to keep an explicitly cleared value instead of falling back to the default.
- The Spec-Driven Loop template declares a `lane` worktree preset, and the bundled `workflow-orchestrator` agent queues parallel work as lanes whenever a workflow declares one: each lane runs in its own fresh worktree, runs the full test command, carries the `committed` end condition, and merges back into the run's checkout, followed by a sequential step that resolves any lane that did not merge cleanly. The template's `laneSetup` variable (default `npm ci`, and it can be cleared) prepares each lane's worktree. Workflows created from the template by an earlier version have no preset and keep queueing parallel steps in the shared checkout.
- A script step can take its script and check from a condition preset: `{ type: script, use: name, params? }` on a queued step, a parallel member or the final step, with a `usedAs: any` preset from the workflow's own `conditions` map. The preset supplies the check fields, so they cannot sit beside `use`; `name`, `enabled`, `color`, `executionMode`, `errorBehavior` and `secrets` stay on the step. Authored `params` take `{{var}}` substitution. Loading and dry runs warn about a missing or unusable preset, and the step fails with an internal error under its error behavior when it runs. The dashboard keeps such a step intact when you edit its name, colour or enabled state, and lets you pick and customize its preset.
- Workflow authors can attach a named condition preset with `{ use: name }` on prompts, parallel members, the final step, or the workflow root. Loading and dry runs warn about unresolved references. The affected phase follows the step's error behavior during execution. A root reference an inline workflow inherits uses the parent's preset, and **Extract to file…** copies that preset into the new file's `conditions`.
- **Child runs belong to their parent run.** A sub-workflow step's child run is stored inside the parent run that started it, so it has no row in the workflow dropdown and no run history of its own. Every launch of a step adds a numbered attempt to the parent run (each parallel member and each `finalStep` pass keeps its own), and a launch fails under the step's `onFail` while an earlier attempt of that step is running or paused. Reach a child from its step: a workflow step's row (and a workflow `finalStep` card) ends in a **›** button that opens the step's definition before it has run and its child run's latest attempt once it has started, also as `Alt+Enter` (`Option+Enter` on macOS) on the focused row and as **Open Workflow** / **Open Child Run** in the step's right-click menu. When there is a choice to make, a **Runs ▾** dropdown lists the step's attempts in the run you are viewing and, for a top-level step, the same step's attempts in the workflow's other runs, and choosing one opens it. One breadcrumb bar then runs from the top-level workflow down to the child, each crumb linking to the exact run that started the level below it, with **Back** to the direct parent, an attempt menu on a step that ran more than once, and a short notice when a link points at an attempt that has since been deleted. A child you are viewing keeps its step list clickable, shows its own run summary, history-search scope and attachment token count, and its header **Stop** stops only that child. In the parent's output, each child run a step started has a summary row: the child's name, state, steps run, duration, tokens and cost for that attempt (including its descendants), the current step while it runs or its failure or last response line afterwards, its worktree branch, merge result and conflicting files, `+N follow-ups` for steps added since the parent last settled the attempt, an `N nested` count, and **Open →**. A step that failed before a child existed keeps its failure message as a status line. **View N changes** on a row opens the changes dialog over that attempt's own changes, with undo and redo restoring only that child's files in the checkout it ran in (refused while the workflow tree runs, when a later step changed the same file, when its worktree is gone, and for an imported run). The dialog closes when you navigate to another run, and a child with no recorded file changes says so instead of opening empty. A badge beside a running workflow's state shows when a sub-workflow needs input, is paused or has failed. **Delete** in a step's **Runs** list, or **Delete Child Run…** in its right-click menu, permanently removes one attempt after a confirmation (refused while the workflow runs or the attempt is running or paused); a view open on a deleted attempt falls back to the step's current attempt or its definition. Moving a run to Recently deleted, deleting its workflow, Clear all history, pruning under `runs.maxRuns` and exporting the run all take its child runs along at any depth, restoring the run brings them back, and a run with a child that is running or paused can't be moved to Recently deleted or pruned (a child whose saved state is unreadable after a crash only counts while the run's runner lock is live, so it never blocks that forever).
- **Follow up a child run.** A file or inline child can be extended and corrected from its own dashboard view, the CLI or MCP, and the changes are saved in its parent run. Steps that ran stay fixed; pending steps can be edited, reordered and deleted (with Undo and Redo), **Queue** adds a step, **Run** adds it and continues the child, **Continue** resumes a stopped or failed child or runs the steps queued on a completed one, and **Stop** stops a child you continued. Run and Continue are off while the parent run executes, and a note says when the parent has already moved past the step. CLI `continue --child` continues a child directly and `append --child` adds steps and then continues it; both refuse while the root runs or another process holds the tree. CLI `step edit`, `step remove` and `step reorder` accept `--child`, and MCP `append_step`, `edit_step`, `remove_step` and `reorder_steps` accept a descendant `run`, to save changes to pending steps without continuing the child, also while the root runs. JSON results include a pasteable `child` selector. A step that any other attempt of the step, or any other pass of a `finalStep` child, already ran can't be edited, removed or moved, since they share one definition; a `finalStep` child's follow-ups also run in its later passes. While a child continues directly, continuing, re-running or starting a new run of its workflow is refused at once with "A sub-workflow of this run is running; wait for it to finish or stop it first". A child that pauses resumes in place (including the CLI's automatic resume after a usage-guard pause), stopping a child stops the sub-workflows running below it, and a child left running by a `continue --child` that crashed or was force-quit is stopped the next time ctrlyoke starts or takes that workflow's runner lock. Direct continuation from MCP is not available; continuing the parent resumes its stopped child. An agent running inside a child can append, edit, remove and reorder its own pending steps over MCP, and those changes are saved the same way. A new run seeded from the parent, and Re-run, carry an inline child's follow-ups.
- **A workflow file's child is recorded with its run.** The first time a parent run starts a step that runs a workflow file, ctrlyoke reads and validates the file once and records a copy of it on that step (a parallel group reads every member's file before any member starts). The child launches from that copy, and so do the step's later attempts, its `finalStep` passes and a rewind in the same run, so a file edited mid-run does not reach it. A file child opens in the dashboard once its parent has read the file. Follow-ups change the run's copy and never write the file, and a copy notice says so; a source notice and a marker beside the copy's step count show when the file changed since it was read or is missing (a file outside the workspace and the run's checkouts, or larger than 1 MiB, is not checked and shows neither). **Re-run** and **New Run (Don't Start)** of the parent read the file again, without the follow-ups. **Test run** works on a file child once its parent has read the file, testing this run's copy, including follow-ups and nested file copies, with the file's own settings and reference base.
- An inline workflow whose step has already run can be edited again: **Edit in a new run**, in the breadcrumb bar of a child run you are viewing and in the read-only banner of a started inline workflow, prepares a new run of the parent (reusing the newest unstarted run when its copy of that inline workflow is unchanged, otherwise copying the run you were viewing) and reopens the same inline workflow there, editable (a step that runs a workflow file opens the new run with that step selected). It is refused while the workflow runs. **Test run** is available on an inline workflow whose step has started, and on a child run you are viewing; it never touches the parent run.
- **CLI and MCP address child runs.** `ctrlyoke history show` and `history steps` take `--run <ref> --child <segment>[#<attempt>][/…]` to read a child (an omitted attempt selects the latest, `--json` output names the `child` selector, and `history search` prints copyable selectors). `continue`, `append` and `step edit|remove|reorder` take `--child` as described above; `rerun` has no `--child`, since a child run cannot be re-run on its own, and `run --child` is refused. `run --json` reports `subWorkflowRuns` as a tree: each entry carries its `stepId` (or the final step's 1-based `pass`), its `child` selector and `attempt`, its `status` and, once it settles, `worktree` metadata, with the child's own children nested beneath it. CLI progress from a sub-workflow is prefixed with the child workflow's name, and `ctrlyoke status` and MCP `global_status` list active child runs recursively beneath their root run. MCP `read_output` and `workflow_status` read, and `append_step`, `edit_step`, `remove_step` and `reorder_steps` change, any descendant of the attached run, at any depth, when given `run: { workflowKey, runRef, child }`; `workflow_status` reports each workflow step's `childRun` with its `child` selector and, while the child runs, its live state and its own `activeChildren`. A parallel-group member can reach only descendants started by its own step or by a step before its group, never a sibling lane's child run; any other descendant is refused with an error naming that rule.
- `CTRLYOKE_WORKING_FILE`, set for hooks, workflow scripts and the ctrlyoke MCP server, names the child run's `run.json` when the script, hook or MCP server runs inside a file or inline sub-workflow: the child's definition lives in the parent run's file and `run.json` holds its execution state. The `ctrlyoke` CLI and MCP tools read such a child through its parent run, so `history show` and `steps --child`, `run --json`, `history search --this-workflow` and the MCP `workflow_status` and `read_output` work from inside one.
- Run bundles carry child runs: exporting a run writes the child runs stored under it (`children/` in the bundle, at any depth) and the recorded copies of the workflow files they ran, redacted like the run itself, and importing restores them under the imported run with their definitions trusted. A bundle that contains a sub-workflow step cannot be imported by an earlier ctrlyoke version.
- **Sub-workflow steps** run another workflow, a file or an inline definition, to completion as a child run with its own harness, variables, final step and output, kept inside the parent run. Running the parent again (Run, Re-run or Continue) adds the step's next child attempt. `ctrlyoke run --var` overrides apply to every file child at any depth, replacing the child's own default for that name, and the unused-`--var` warning counts a name any file child references. The parent waits for the child and can use its nested output in later steps (`$previous`, `$step:N` and their `:summary` forms). Continuing the parent run reconnects to a stopped child and re-runs the step its stop interrupted, in the checkout and with the reference base and trust its launch recorded. Typed workflow paths in the editor receive an advisory backend check after typing pauses and on blur, without rewriting the value or replacing launch preflight.
- **Queue a workflow as a sub-workflow.** The new VS Code command **Queue as Sub-workflow with ctrlyoke** (`ctrlyoke.queueAsSubWorkflowFromContext`), in the Explorer and editor-title ctrlyoke menus next to **Queue Steps with ctrlyoke**, adds one workflow step that runs the file as a child run instead of copying its steps in. A workflow that is running, pausing or paused runs it after its queued steps; a finished, stopped or failed run continues with it. The file is parsed and looked up when it is queued, as the step will look it up when it starts (from the run's worktree when it runs in one), so a broken file, or one outside the workspace and its trusted external roots, is refused at once. In the dashboard, the same action is **New → Queue as Sub-workflow…** and **Queue as Sub-workflow** on a workflow file in the workspace viewer (**Append and Continue as Sub-workflow** while you view a run); right-clicking the run you are viewing in the workflow dropdown offers **Queue Workflow to Run Next…** while it runs, pauses or has finished, and **Run Workflow Alongside Current Step…** while it runs, which joins the file as a child run to the step running now (not between steps, not in the final step, and not when `queue.maxParallelSteps` is 1).
- Sub-workflow steps can be members of a `parallel` group, so each member runs as its own child run, in its own worktree when the child sets one. Every member's child is resolved and checked before the group starts: a missing or invalid child, or a cycle, fails only that member under its `onFail`, as does a member that joins while the group runs, or waits for a free slot, and fails the check made when it starts. A member whose child sets `merge: true` cannot share a group with a member that works in the parent's checkout (a prompt or script member, or a workflow member whose child has no `worktree`); the group fails preflight and names both. Lanes that finish close together settle and merge one at a time: a lane whose child sets `merge: true` waits up to two minutes for its siblings' merges instead of ending `blocked`, and merges on top of them, so only a real conflict ends `conflict`. Stopping the run while a lane waits ends that wait at once; the lane's merge is reported `blocked` and its branch is kept. When the group runs members side by side, a dirty parent checkout is checked once for the whole group, so every worktree member branches from the same commit; at `queue.maxParallelSteps: 1` each worktree member is checked when it starts. A member waiting for a free slot starts from the copy of its child file read when the group started. Stopping the parent stops every member's child. Under `failFast`, a failing member cancels its siblings' children and the group fails under that member's `onFail`, as it does with prompt members. Stopping one member's child directly lets its siblings finish, then stops the parent instead of moving past the group without that member; continuing the parent reconnects that member to its child run. After a window reload or a crash while members run, continuing the parent reconnects each running member to its child run and worktree instead of starting a new one. The CLI runs concurrent children headless. Members whose children have no `worktree` share the parent's execution root as prompt members do, so several of them run side by side in a managed or named parent's worktree, and continuing after a reload reconnects each one there. A worktree child can fan out itself: its lanes branch from and merge into the child's worktree, every worktree is placed in the main checkout's worktrees folder, and the child then merges the combined work into its own parent's checkout. Two members whose children name the same named worktree branch, compared after `refs/heads/` is stripped, fail the group's preflight before any member starts and are both named. A named-worktree member branches from its `base`, else the parent's `HEAD`, never merges, and reuses its worktree when it already exists; a child naming the named worktree its own parent runs in fails to start under its `onFail`. A step after a group can read each settled member's branch from the run's timeline, so a "merge and fix" step between two waves can merge the first wave's branches and commit, and the next wave branches from that commit; a merge step that leaves the main checkout dirty fails the next wave's worktree members before any starts.
- **Workflow mode in the step editor.** The editor's step-type picker has a third option, **Workflow**, for sub-workflow steps that run a workflow file: a **Workflow file** field with **Browse…** (VS Code's file picker in the panel and a workspace workflow-file list in the browser dashboard; both store the path relative to the workspace as **Queue as Sub-workflow** does and refuse a file the step could not start from), an **On Fail** select, and the step's colour, name and enable toggle. Run, Queue and Update save it as `{ type: workflow, workflow: <path> }`, and clicking a file workflow step in the steps panel opens it in the editor. A **File** / **Inline** switch also picks the inline form, whose **New inline workflow** and **Edit inline workflow →** open the inline workflow in the dashboard (see the inline workflow entry), and switching between File and Inline in one edit keeps both the path and the inline step. Steps with an inline definition, including agent-queued lanes, open editable and can be moved into the editor. **Move to Editor** is unavailable while the new-step editor holds an unsaved workflow step, as for a script draft.
- Editor completions in `.ctrlyoke.yaml`/`.json` files know sub-workflow steps: `type` offers `workflow`, a `type: workflow` step offers only its own keys (picking `workflow` on an untyped step writes `type: workflow` too), the `workflow` value lists workspace workflow files in VS Code, and an inline definition offers the keys of a workflow file (or of one prompt, script or workflow step for the shorthand), with step numbers, sessions and `$previous`-style references resolved against its own steps. `sessionId` does not offer workflow steps, and single-step script and workflow roots do not offer `conditions` or `worktreePresets`, which they reject.
- **Agent-queued lanes.** A workflow can declare named managed `worktreePresets`, and an agent using the built-in ctrlyoke MCP server can then queue a step, flat or as a parallel group member, as a lane in its own fresh worktree by passing `worktree: { "use": "<preset>" }` to `append_step`. The lane is stored as an inline sub-workflow step with a copy of the preset, so editing the preset later does not change lanes already queued; the agent can name a preset but never supply its fields, including `setup`. `workflow_status` lists the presets under `metadata.worktreePresets`, and `append_step` reports each lane's `worktreePreset` in `effectiveSettings`. A workflow without presets refuses `worktree`. `edit_step` edits a pending lane's prompt fields, switches it to another preset with `worktree: { "use": "<preset>" }`, turns it back into a prompt step when `worktree` is listed in `clearProperties`, and turns a pending prompt step into a lane; other workflow steps (file references, inline scripts, multi-step inline workflows, inline definitions that also declare `vars`, `maxSteps`, `conditions` or `worktreePresets`, children with `onFail` or without a managed worktree) stay uneditable through MCP. A `merge: true` lane joining through `parallelWithCurrent` is refused beside a member that edits the run's checkout (a prompt or script step, or a workflow step whose child has no worktree), with the same message as the parallel-group check, and so is an `edit_step` that would create that pairing in the running group. `append_step` warns about lanes queued without an end condition, flat or in a parallel group, when the workflow declares condition presets. `workflow_status` reports a running workflow step's child run, its live `executionState` and a lane's branch, before the child settles. In the dashboard, a lane's step row shows its prompt, the harness and model it inherits, marked expected while its child runs (again while a continued child runs) and replaced by the harness and model the child actually ran with once it settles, coloured by that harness in the steps list, chip rail and output alike, and a worktree badge that names its branch (a named worktree's from the definition, a managed one's once the child creates it); on a narrow row the worktree badge shrinks to its icon and the Workflow badge folds into the step's workflow icon, so the title keeps most of the row; a lane that completed but whose merge ended `conflict` or `blocked` gets a warning badge with the reason, and the step's output area shows its outcome, branch, merge result and any conflicting files. `run --json` reports each settled child's `worktree` metadata, including its merge result, in `subWorkflowRuns`.
- A workflow started as a sub-workflow can read the output of the workflow that launched it. Use `$parent:previous`, `$parent:step:1,3-5`, `$parent:all`, `$parent:finalStep` or `$parent:allFinalStep` in a prompt, or `priorContext: { parent: previous }`, with the same `summary` option as local references. Parent step numbers are the parent's own, and a child sees only the parent steps that finished before it launched. A parallel-group member cannot read its own group. Previews and token counts for a prompt in a child you are viewing resolve `$parent:` references against that child's own parent run. Agents using the MCP tools cannot add these reads, and a workflow that no parent started fails when it reaches one.
- A Dry Run (and `ctrlyoke run --dry-run`) of a multi-step inline sub-workflow lists the child's own steps, parallel groups and final step under its entry, resolved with the settings and variables the child inherits (including the settings tool-permission mode, end and pre-conditions, error behavior and hooks that a launched child seeds for itself), and expands nested inline workflows the same way; in the dashboard the entry is collapsed until you open it, an unstarted inline preview offers editing, and **Dry Run Step** inside an inline workflow previews that step with the settings it inherits. A workflow step that runs a file stays one **Runs** _file_ entry. `--json` output includes an optional `subWorkflow.nested` object (`summary`, `queueStepCount`, `finalStepOnly`, `steps`, `finalStep`, `parallelGroups`, `parallelGroupPreflights`) on such a step.
- A Dry Run (and `ctrlyoke run --dry-run`) previews a workflow step that runs a file as one **Runs** _file_ entry, without expanding the child's steps, and a single-step inline definition as the prompt or script it holds, resolved as its child run will start it: the parent's settings and variables, substituted once by the child, `$previous`-style references left to the child run, and a note when it runs in its own worktree.
- **Inline workflows.** A sub-workflow step can hold a full workflow written inside it, instead of a file path: several steps, `parallel` groups, a `finalStep`, `vars`, `maxSteps`, `conditions`, `worktreePresets` and a `worktree`, and further workflow steps, inline or file, nested to any depth. A single prompt, script or workflow step is still accepted as a shorthand. File metadata, trusted external roots and run bookkeeping stay with the enclosing workflow. The child inherits the parent's execution defaults (sandbox included), effective variables, trusted external roots and, without its own `worktree`, the parent's worktree; values on the inline definition take precedence, and `--var` beats every authored default. Inside the definition, step numbers, sessions and `$previous`-style references address its own steps, counted from 1; to read the parent's output instead, use `$parent:` references. Each launch of a step adds a child attempt to the parent run, and history, prior-output previews, the step list and the breadcrumb label an inline workflow by its own `name`, or an unnamed multi-step one by its step count. In the dashboard, an inline workflow is edited in place: **New inline workflow** or **Edit inline workflow →** in the step editor's Inline form opens it, a saved queue step can be converted to one from the step editor (nothing is written until the first edit inside), each change is saved to the parent workflow as you make it, and a breadcrumb bar with **Back** under the header moves between nested levels. Inherited values show where they come from, the worktree of an inline workflow that omits one shows as **Parent's checkout**, and trusted external roots are read-only there. An open inline workflow keeps the workflow switcher, **New**, **Load from File** and **Import Run** (which leave it only once the new workflow opens) and **Save** (which saves the whole workflow it belongs to); its Run, Pause and Stop control a **Test run** instead, which runs the inline workflow on its own in an isolated checkout without changing the parent or locking it, lists its runs behind the header's **Test runs** segment, and shows a **Test run** badge on the step, or on a final-step wrapper, while one is live. Its steps and settings are edited inside it rather than in the step editor. Editing the parent warns when a change shifts a `$parent:` reference inside an inline child. An inline child launched from a parent inherits the parent's authored settings, not the ones filled in from settings when the parent started, and reads the rest from settings as it launches, so a resumed parent starts new children with current settings while keeping its own; children already started keep what they launched with. Runs started by ctrlyoke 0.10.0 or earlier did not record which settings they filled in, so inline steps added to those runs inherit those filled-in values.
- An inline workflow can be started from an existing workflow, including through the dashboard sub-workflow queue actions. In the step editor, **Copy from existing…** (Inline form, no definition yet) lists the project's other workflows, and **Inline a copy** (File form) copies the workflow file the step names. Either one shows a confirmation first, naming the source (a file, so dashboard edits to that workflow's runs are not included, or its latest run or draft), the file-level keys, trusted external roots and settings defaults left out, and any reference that cannot be carried over; a reference with no valid spelling in the step blocks the copy. Confirming puts the copy into the step as an unsaved edit, so Save and undo work as for any other change. A copied inline workflow offers **Refresh from <source>** while the source exists, after the same report and a confirmation that replaces local edits, and **Extract to file…** on any inline workflow's summary card writes it to a new workspace file (never overwriting one) after a preview of the inherited keys, variables and trust it carries.
- Starting a worktree sub-workflow checkpoint-commits dirty changes in its ctrlyoke managed parent worktree. A dirty main checkout or named worktree fails the child start and follows `onFail`.
- A sub-workflow child with its own worktree branches from its parent's checkout: `base` defaults to the parent's `HEAD`, the target branch is the parent's branch, and `merge: true` merges into the parent's checkout, so a child of a managed parent merges into the parent's worktree branch rather than main. A `merge: true` child can merge into the checkout its waiting parent runs in. Child history stays under the initiating checkout.
- MCP `workflow_status` reports the latest finalStep sub-workflow child and its 1-based pass number.
- Resuming a parent workflow step reconnects to its recorded child run. A completed child is not run twice; an interrupted child continues from its saved run and re-runs the step its stop interrupted, while a new parent run starts a fresh child. A stopped `finalStep` pass reconnects to that pass's child.
- MCP `workflow_status` and `ctrlyoke history steps --json` report each finished step's last-attempt `tokens`, `cost`, `contextWindow` (used, size, percent) and `compactionCount`, `history steps --json` also reports them per final-step pass, and `workflow_status.finalStep` reports them for the latest finished pass (`usagePass`). A step that recorded no usage leaves the fields out. This lets an orchestrator see per-step cost and context when it reviews a round. `workflow_status` also has a `self` block, so a running step can read its own `contextWindow` and `tokens` before cutting its work short for context.
- **Usage guard.** A workflow's `usageGuard: { pauseAtPercentUsed: 90 }` pauses the run between steps before a prompt step, a final-step pass or a parallel group starts on a harness whose quota window is at or above that percentage. The step stays pending, Resume or `ctrlyoke continue` starts it, and the run records why it paused (harness, window, percent used, reset time), which the dashboard, MCP `workflow_status`, the CLI's run summary and `ctrlyoke status` show. The guard reads the quota ctrlyoke already has and never refreshes it; missing or stale quota, a harness that reports none, and `usageTracking.enabled: false` never pause. Script and sub-workflow steps are not checked. In VS Code and the CLI the run resumes by itself about a minute after the window resets (`resumeAtReset`, on by default), in VS Code also after a restart; the CLI waits in process and Ctrl+C leaves it paused. A manual Resume or `ctrlyoke continue` pushes through a full window for that harness until it resets. With `fallbackHarnesses: [copilot-cli]`, a step moves to the first listed harness that is ready, has room and offers a model of the same family (Copilot's `claude-opus-5.5` for Claude Code's `opus`) instead of pausing, for that dispatch and its retries only; a step that would resume a session never moves, and a parallel group still pauses if any full member can't move. The Large Spec Loop and Bug Hunt Loop templates write `usageGuard: { pauseAtPercentUsed: 95, resumeAtReset: true }` into their workflows, so they are guarded by default; edit or delete that block to change it. The properties panel's Validation tab has a **Quota Guard** toggle that starts at 90%, with the threshold shown as a percentage and the fallback harnesses in a list you check and drag into the order they're tried in. The new `defaults.usageGuard` setting (off by default, and editable in Settings > Workflow Defaults > Validation or with **Set as Default**) is the guard new workflows start with and workflow files without a `usageGuard` get; `usageGuard: null` turns it off for one workflow. See [Usage guard](https://ctrlyoke.dev/docs/workflows/usage-guard).
- `ctrlyoke usage [--harness <id>] [--json]` shows each harness's stored quota windows (percent used, remaining, reset time, stale readings marked) and this workspace's observed tokens and estimated cost for the day, week and month. It never refreshes a harness.
- MCP `list_harnesses` reports each harness's quota `usage` (percent used, reset time, and whether the reading is stale), the user's `usageWarningPercentUsed` level, and a `modelFamilies` map, so an agent can choose a harness with room left and see that two harnesses offer the same model. `usage` comes from the stored reading, is never refreshed by the tool, and is left out when `usageTracking.enabled` is off.
- `ctrlyoke history list --include-tests` lists the test runs of inline workflows, indented beneath the workflow they test. They are hidden by default, as are their dropdown rows and startup auto-load; select one by its exact workflow key. Their `--json` rows carry an optional `testRunOf` (the tested workflow key and inline path), and an executing test run's `global_status` / `ctrlyoke status` row carries `testRunOf` with a "Test run of …" label. Moving a workflow to Recently deleted, or clearing history, takes its test runs with it and is refused while one is live.
- **Large Spec Loop** built-in template for specs too large for Spec-Driven Loop. It has only a final step, and every pass is a fresh headless session that reviews the last round of queued steps, records progress in a `## Progress` section of the spec, and queues only as much next work as one pass can review, so no single review faces the whole spec. Because the plan lives in the spec, a stopped run can be started again and picks up where it left off. Its clean-tree check is the built-in `committed` condition preset.
- Keyboard shortcuts open and close the dashboard's panels: `Alt+S` the Steps panel, `Alt+Shift+S` the step editor, `Alt+O` the output, `Alt+P` Workflow Properties, `Alt+Shift+P` the prompt properties drawer (expanding a collapsed step editor; prompt steps only), `Alt+G` Global Settings and `Alt+X` the workspace viewer (browser dashboard only). On macOS use `Option` for `Alt`. The tooltips of each panel's buttons show its shortcut.

### Changed

- Secondary buttons show the theme's button border, so they read as buttons in themes with a transparent secondary background, such as Default Dark Modern.
- Dashboard dropdowns unroll from their button when they open and roll back when they close (instantly when the system asks for reduced motion).
- The steps panel and header ignore unrelated streamed output entries, keeping their renders stable during ordinary CLI/status appends.
- Dry Run and inline step cards show harness details only for prompt steps; script steps no longer inherit a harness or permission display.
- Antigravity moves generated prompt content to a temporary file above 150,000 characters so long commit excerpts do not hide the step instruction.
- Restoring a deleted workflow reattaches resident instances to their original run or draft file, so inline and parent edits continue in the restored lineage.
- When a sibling VS Code window continues a run, viewers switch to its external watch entry for live updates and return to the local run view when it finishes.
- Workspaces inside directories ignored by an enclosing Git repository are treated as non-Git workspaces for workflow discovery, hosted search and execution lease scoping.
- Search History now opens and closes with `Alt+K` (`Option+K` on macOS) instead of `Ctrl+Shift+F`, matching the dashboard's other panel shortcuts, so `Ctrl+Shift+F` reaches VS Code's own Search again while the dashboard has focus.
- When another VS Code window takes over a run, local instances close retained interactive terminals as superseded and stop recording follow-up activity.
- Harness processes no longer report statusline data to an outer ctrlyoke run when their own statusline tracking is disabled.
- The output pane's **Full screen** button is now **Focus mode**: the output and the step editor fill the dashboard together, with the header, side panels and phone footer hidden, so you can reply to a response without leaving it. Collapse the step editor to get the old output-only view. `Esc` leaves focus mode only when pressed outside the step editor, and the exit button stays on the output bar when the output is collapsed. Opening Search History, Global Settings or the workspace viewer leaves focus mode, so they no longer open hidden behind it.
- When the dashboard is narrower than 640 px (a phone, or a narrow VS Code side panel), the header is now a single row: **New**, the workflow name, and a **⋮ More actions** button. That menu holds Save, Undo, Redo, Back and Forward in the same order as the wide header, followed by Search history, Explore files and changes (browser only) and Global settings. Run, Pause and Stop moved to a new bar at the bottom of the screen, between the Steps and Workflow Properties buttons, and all three now always show instead of hiding when the header ran out of room. The bar shares the header's background, and its buttons sit on its bottom edge with a wide gap above them, so a tap aimed at the editor footer's pickers doesn't land on Run, Pause or Stop. On a touchscreen the bottom bar hides while the keyboard is open.
- The workspace viewer now opens below the dashboard header instead of covering the whole window, like Search History and Global Settings, so the header keeps showing which workflow you're on. Only one of the three is open at a time: opening one closes the others. **Explore files and changes** now stays highlighted while the viewer is open and closes it when selected again. Global Settings now slides down from the header like the other two. On narrow screens all three also cover the bottom bar.
- On phones and other touchscreens, the dashboard header's buttons are taller (40px instead of 30px), so they are easier to tap. Their widths and the header layout are unchanged, and a narrow VS Code side panel keeps its compact buttons. The editor footer's buttons (quick pickers, Properties, Run, Queue and the edit buttons) and the terminal key bar's keys get the same height there. The bottom bar's buttons are 36px, since they are wide. The Output and Editor section headers grow too (38px rows with 32px buttons), and a collapsed Output or Editor panel is now exactly as tall as its header. Their buttons now share one style everywhere: the same spacing, and the same hover background and highlight colour.
- The dashboard header now uses the theme's editor background, so it stands apart from the Output section header below it.
- Template dialogs show declared variables in `_templateMeta.variables` order, followed by undeclared variables in their first appearance order.
- The bundled loop templates (Spec-Driven, Feature-Driven, Bug Hunt and Bug Drain) use the built-in `committed` condition preset for their clean-tree check, with its generic retry prompt. Before, each carried its own copy, and its retry prompt named the test command; the loops' prompts still name it.
- Workflow schema v2 requires condition presets to declare `usedAs`; existing workflows migrate automatically.
- Settings schema v3: `defaults.endCondition` and `defaults.preCondition` can name a built-in or library condition preset (`{ use: name }`), and **Settings > Workflow Defaults > Validation** picks them from **None**, the fitting presets, or **Custom** instead of a checkbox. A new run gets the reference and a copy of the preset in its `conditions`, or the resolved condition when the workflow defines a different preset of that name. Workflow Properties offers **Set as Default** for a built-in or library preset the workflow holds unchanged. Existing settings migrate automatically; an older ctrlyoke reads v3 settings but won't save them.
- MCP `append_step` and `edit_step` now reject a condition preset attached where its `usedAs` doesn't allow it, such as an `endCondition` preset used as a `preCondition`, and reject retry overrides on a `preCondition`.
- An end condition's explicit `onFail` now always wins over its `retryPrompt`. `onFail: stopWorkflow` stops at the first failure instead of retrying first, so choosing Stop Workflow in the editor now actually stops. A `retryPrompt` still turns on retries (with a non-zero `maxRetries`) when `onFail` is left unset.
- When awaiting-input notifications are enabled, ctrlyoke also runs its hook before and after each tool call and on prompt submit to clear the waiting state.
- Very large run views now load tool calls, tool results, commands and file edits as you scroll, showing a “Loading…” placeholder until they arrive. Find shows an approximate count (≈) until matches in unloaded output are confirmed.
- Agents queuing steps move a step off its default harness only when that harness's stored quota window is at or above `usageTracking.warningPercentUsed` (80% by default) and resets after the step will likely finish, preferring a harness that offers the same model family; a stale or missing reading changes nothing.
- Queue steps retain their identity when a workflow run is seeded from its draft or an earlier run; execution data is cleared for the new run.
- The step editor's **Prompt** / **Script** switch is now a compact step-type dropdown. It shows the current type's icon, plus its name when the editor is wide, and lists every type with a short description. On a narrow dashboard the header has room for the step name and token count again.
- `ctrlyoke status` now ends its table with the `ctrlyoke history steps` command that shows each step of a listed workflow, ready to paste when one workflow is listed. `--json` output is unchanged.
- New worktrees are placed beside the repository's main checkout (`<main>.worktrees/`) even when created from a linked worktree, instead of in a nested `<worktree>.worktrees/`. A run started in the main checkout uses the same folder as before; an explicit `worktrees.root` still wins.
- Claude Code's 5-hour and weekly quota now updates after headless steps too. Headless Claude Code never runs its status line, which was ctrlyoke's only source for the quota, so a run of headless Claude steps left **Stats & Usage** and the harness picker showing the value from your last interactive step. ctrlyoke now reads the quota that Claude Code includes in its headless output. This works with the Claude status line turned off.
- After an interactive Claude Code step ends, ctrlyoke keeps reading its quota for as long as the step's terminal stays open. Messages you type into that terminal yourself now update **Stats & Usage** and the harness picker; before, anything Claude reported after the step ended was ignored.
- Run bundle path rewriting now preserves JSON escape sequences immediately following workspace and home paths.
- Pending rewind operations now leave run files and snapshots untouched when the lineage descriptor or run file was written by a newer ctrlyoke.
- Final-step pass condition summaries are retained in run files and `ctrlyoke run --json` results.
- `import --continue --json` reports continuation errors on stderr while keeping its single stdout result line.
- Workflow `maxSteps` placeholders now enforce the run-wide limit on appended steps and report numeric limits in MCP status.
- Run bundle imports refuse newer workflow definition, run file, and timeline schemas before creating history.
- Prompt-file resolution follows symbolic links only when their targets remain inside trusted workspace, state, or approved external roots.
- An `@` directly after `/`, `\`, `.` or `:` (as in a URL or `docs/@types`) no longer starts a file reference, and inserted references to paths ending in punctuation are quoted so the punctuation stays part of the path; the prompt editor adds a space when it inserts a reference right after one of those characters.
- `secret rm` now reports `removed: false` when the name is absent from the selected scope and points to the other scope when it holds that name.
- `uninstall --json` now includes the standard error envelope for bundled-CLI refusals and adds `success: false` and `error.message` when harness settings cannot be updated.
- A Codex step with `sandbox: true` now fails at launch when `additionalArgs` passes `--add-dir`. The flag added a writable directory outside the workspace while the dashboard still showed the sandbox as On, the same widening ctrlyoke already refused for `-c sandbox_workspace_write.writable_roots`; under `sandboxMode: read-only` it made interactive Codex exit at launch. Approve the directory as an external root (`permissions.trustedExternalRoots`) instead.
- Community templates installed before install provenance was recorded are recognised and marked when their files still match the library; edited or unavailable copies remain untouched.

### Fixed

- On a narrow screen such as a phone, the editor footer's **Agent** picker no longer runs off the right edge. Agents with long descriptions widened the popup past the screen; it now stays on screen and truncates the descriptions.
- Opening the diffs of a large run's steps from history no longer freezes the dashboard for about a second per step. ctrlyoke read the whole run timeline once for every step you opened; it now reads it once for the run and answers every step from that.
- `ctrlyoke history steps` no longer reports every finished final-step pass as `running` (with no completion time) when the final step has a pre- or end-condition, and `history show --step running` no longer selects those finished passes.
- An end condition with a `retryPrompt` and `maxRetries` but no `onFail` retries when it fails, and the step editor and execution preview now say so: On Fail shows Retry with the retry prompt and max retries, instead of Stop Workflow.
- Antigravity edits made with agy 1.5's `edit_file` show the real diff with line numbers again, and their per-edit **Undo** works again. agy 1.5 stopped putting the diff in its transcript, so ctrlyoke showed only the replaced and replacement text, and an edit that changed several occurrences looked like one change. ctrlyoke now reads the diff, read-only, from agy's conversation database. A `write_file` append now shows where in the file the lines were added. The standalone CLI needs Node 22.13 or later for this; on older Node it falls back to the replaced and replacement text.
- Undoing a single edit in a file with Windows (CRLF) line endings keeps its CRLF line endings. Before, the per-edit **Undo** on a Claude Code or Antigravity edit rewrote the whole file with LF line endings. Undoing a whole prompt already kept them.
- In a large output pane, scrolling into the top or bottom and then turning the mouse wheel further (or dragging further on a touch screen) now shows the real output there at once. Before, the "Rendering…" placeholders stayed until you stopped turning the wheel, even though the pane could not scroll any further.
- The Claude context-window bar uses the window Claude Code reports for the model instead of a size ctrlyoke guessed from its name, so Haiku 5.5 now shows 1M instead of 200k, and a future change to a model's window needs no ctrlyoke update. ctrlyoke asks `claude` once per model (no turn, no tokens) and keeps the answer; until it arrives, or where `claude` cannot be run, the old name-based estimate applies, now treating bare `haiku` and Haiku 5+ as 1M.
- Antigravity file reads, edits and writes show as file operations again, with the clickable path, line range and diff, instead of raw calls such as `read_file(Path: …, StartLine: …)`. agy 1.5 renamed its file tools to `read_file`, `edit_file` and `write_file`. The older tool names from earlier agy versions are still recognized.
- A Copilot compaction now shows in the output pane and puts the compaction mark on the step's context-window bar. Copilot's newer CLI reports it as `session.compaction_complete`, which ctrlyoke did not read, so a step that compacted looked as if it had not.
- Appending a step to a finished Copilot run and continuing it no longer leaves the step running forever when the prompt is sent to the Copilot terminal kept open from the earlier run. Copilot reads its hook files each time a hook fires, and the finished run had deleted them, so ctrlyoke never saw the turn end. The hook files are now written back before the prompt is typed into the reused terminal.
- Choosing a Managed or Named worktree in Workflow Properties, or toggling one of its checkboxes, no longer writes an empty `base` or `setup` into the workflow file. An empty `base` is refused by the schema, so the workflow then failed `ctrlyoke validate`. A blank Base, Setup or Directory field is now left out of the file.
- In the steps panel, steps that have not run yet now use your `ui.harnessColors` overrides for their colour rail, as the chip rail, the output pane and already-run steps do. Before, they always showed the built-in colours.
- Stopping a long-running script now waits for its process runner to shut down instead of waiting for the detector's 10-second fallback.
- Stopping a run that is paused inside a parallel group now stops it. Before, it stayed in Cancelling, waiting for a group that had already paused. Continue still resumes the group at its unstarted steps.
- Stopping a paused run no longer cancels anything. Before, the step after the pause was marked cancelled and Continue skipped it, and inside a parallel group the dashboard showed an already completed member as cancelled. Continue now runs the step the pause stopped before. A stop pressed just as a run reached its pause no longer waits 10 seconds.
- Stopping a paused worktree run now finishes it the way stopping a running one does. A managed worktree is committed, landed and merged as its `merge` setting says, and the run gives up its worktree and its lock. Before, it kept both after the stop, so the worktree was never settled and sync and other runs went on waiting for it. As when a running run is stopped, a managed worktree lands only if the harness's files (hooks, MCP config) are proven gone from it, and the run's terminal tabs in the worktree are closed. A Continue pressed while such a stop is still finishing is ignored, with a message saying so. A Stop pressed just after a Continue, while the pause is still unwinding, now stops the run where it paused instead of cancelling the next step, and a second Stop of a paused run (a double click, or a parent stopping it at the same time) no longer waits 10 seconds or cancels that step. A Stop pressed while the pause is still being recorded now waits for it to finish, so the harness file check covers every harness that ran and the worktree is landed once. A Continue pressed just as a managed worktree run pauses after a final step that queued more work now carries on in the same worktree. Before, the pause committed and landed the worktree as if the run had ended, and the rest of the run started in a new one and landed again. A Stop no longer waits forever when cleaning up after the pause fails (a harness terminal that throws while it is closed): the failure is logged and reported, and the run still stops and gives up its worktree and lock. A Continue whose start fails before any step runs now fails the run and settles its worktree and lock as any ended run does, instead of leaving it running with nothing to do and keeping both. A Stop pressed just after a Continue, while the pause is still unwinding, no longer waits behind another run's worktree landing: the merge is recorded as blocked and the branch and worktree are kept, as when a lane is stopped while it waits.
- A parallel-group member that joins the group while it runs, or waits for a free slot, and fails the check made when it starts (for example, it resumes a session a running member holds) now fails alone. Before, it cancelled the members still running in a `failFast` group.
- A managed worktree run continued from a different checkout than the one it started in keeps the base, target branch and source checkout it was created with, instead of overwriting its ownership record or failing with a branch collision. If that source checkout has been removed, the continue fails and names it. A failed-setup managed worktree whose source checkout was removed is now cleaned up on the next managed run.
- The MCP tools `append_step`, `edit_step`, `remove_step` and `reorder_steps` now work on a paused worktree run. A worktree run keeps its runner lock while paused, and these calls were refused with `Cannot append while this run is executing (state paused)`; the same calls already worked on a paused run without a worktree. The changes take effect on Resume.
- Undo and redo are now refused for a run that a CLI or another VS Code window is executing, as they already were for a run this window executes. Before, a stale dialog or a hosted tab that had not caught up could restore files under a step that was still running.
- Run bundle imports now accept empty change patches and retry errored runs from the failed step, with matching export and preview positions.
- Headless Codex and Copilot control handshakes now fail promptly when the child exits, and failed queued Copilot steers release the ACP session.
- Interactive script processes killed by an external signal now follow `errorBehavior`, while user Stop records the attempt as cancelled.
- Fresh execution starts now clear stale live context-window readings.
- Run bundle exports now rewrite workspace and home paths when runs and exports use different symlink spellings.
- JSON run-family results now include an error envelope when a trust or workspace-settings approval is pending.
- Streamed line-length checks no longer count a held-back carriage return at a chunk boundary.
- Unranked file and prompt-file completions now sort paths by numeric depth.
- Prompt-token completions now open after JSON-style character escapes in JSON strings and YAML double-quoted scalars.
- Raw snippet diffs now treat missing trailing newlines consistently, preserving unchanged final lines.
- CLI unused-variable warnings now account for referenced prompt files, and runtime unresolved-variable warnings follow each field's fence substitution policy.
- Node file watchers now report dotfile events, and single-file watches treat glob metacharacters literally.
- Workspace writes to a field inside a whole-value sensitive setting now approve the newly written value without approving requests that were already pending.
- Hosted diffs now handle signed commit metadata and staged-deleted binary files.
- Changes dialogs stay read-only and clear their selection after a run starts while they are open.
- Detached headless CLI and script process groups are killed when ctrlyoke exits, and `ctrlyoke run` shuts down gracefully on SIGHUP.
- Timed out shell scripts now escalate SIGTERM to SIGKILL for surviving POSIX descendants.
- Interactive script PTYs now receive workflow variables as `CTRLYOKE_VAR_*` and run without inherited VS Code environment variables.
- Prompt links in workflow files now scan decoded prompt values, so escaped, quoted, and comment-contained references match runtime prompt text.
- Prompt editors now ignore prose punctuation when deciding whether an `@` mention has a file path marker, matching runtime reference parsing.
- Commit-message diffs now include untracked symbolic links without reading through them.
- Workspace secrets now resolve through symlinked workspace paths, and existing path-based secret keys migrate on read.
- Headless Qwen usage now includes the process-wide stdout result total and correctly prices cached input tokens.
- `import --continue` now reports the imported run, continues it in the same process, and preserves a single JSON result with the continuation exit code.
- PowerShell command quoting now escapes ASCII and typographic single-quote characters in script invocations, previews, and Windows CLI lookup.
- The prompt editor preserves dirty step edits in Recent Prompts and protects non-empty script drafts when replacing editor content.
- Custom templates no longer inherit community install markers, and community install provenance preserves YAML comments and formatting.
- MCP step preset lookup rejects inherited object property names, preserving the run's authored gates.
- Stale-lock normalization settles a recovered run before a successor can acquire its runner lock.
- `history show` treats recorded condition and worktree-setup script results as terminal, including in existing run histories.
- Workflow discovery, file search, the hosted file viewer and run export work in folders that are not git repositories when Git runs in a non-English locale.
- Script step comparison fields now accept whole-value variable placeholders without failing schema validation.
- Merged settings now reflect workspace trust decisions changed by another process without requiring a settings-file update.
- Git diffs used for commit messages and prompt attachments stay free of ANSI colors, and `commit --all` handles repositories with no commits in every locale.
- Commit history, metadata, and diffs stay clean when Git is configured to show signature verification.
- Run bundle workspace patches ignore user Git diff settings and remain applicable on import.
- Queue run-file updates preserve unknown runtime metadata and refuse writes to runs created by a newer ctrlyoke.
- Invalid `run` and `rerun` override flags now fail before creating persisted history.
- Pending-step **Send as Steer** uses unsaved edits and restores the step after a failed delivery without losing the editor draft.
- Claude and Qwen stream-json headless control channels now apply an interrupt only to the next result record.
- OpenCode headless steering continues polling after an idle 204 response and stops when the session ends.
- `secret check --json` now reports missing values and unapproved grant names in its failure envelope.
- History prune now keeps project history for repositories on volumes that are not mounted.
- The community template index appears before legacy-install checks; templates are downloaded in parallel only for scopes with an unmarked local copy.
- Parallel workflows now allow sibling `$step:N` tokens written inside inline or fenced code, where the runtime leaves them literal.
- Timeline appends interrupted by a crash before the run manifest was updated are rolled back on the next append, so event sequence numbers stay unique.
- MCP step additions and edits reject unknown harness ids even when harness capabilities have not been detected.
- Hosted server identity proofs are bound to the responding port, preventing relayed probes from identifying a port squatter as a sibling server.
- The public standalone shim sends a same-origin resource policy so unrelated sites cannot embed its workspace-specific script.
- Runner-lock heartbeats retry transient file-sharing rename failures and clean up temporary files.
- Copilot `--model auto` attempts now record the model Copilot selected and avoid pricing an unresolved alias as another provider's model.
- Prior-context summary budgets now retain the newest final-step pass and omit older queue steps first, including when context comes from an addressed run.
- Community template uninstall now verifies library install provenance and removes only its recorded file, protecting same-name user templates.
- Run bundle exports no longer include their in-workspace staging or previous bundle files in the workspace patch, and imports rewrite only references to bundled assets.
- The CLI synopsis now lists the stream-delta export option and the import continuation and changes options.
- A closed stdout or stderr pipe during workflow execution now stops the run cleanly and releases its runner lock.
- Git branch suggestions keep bare names when tags collide, and ambiguous worktree directory suggestions insert full paths.
- Harness detection retries no longer freeze other dashboard actions while CLI checks run.

## [0.10.0] - 2026-11-24

### Changed

- Tested with Copilot CLI 1.0.115, Claude Code 2.1.331, Codex CLI 0.172.0, OpenCode 2.4.1, Qwen Code 0.28.4 and Antigravity CLI 1.5.16.
- When ctrlyoke runs in your home directory, the workspace `.ctrlyoke/` folder is your user `~/.ctrlyoke/`, so ctrlyoke now treats them as one layer. Settings, MCP Manager and Agents & Skills Manager offer only the **User** scope. Settings no longer show every user value as a workspace override, and resetting or removing one no longer deletes it from your user files. Steps still write the harness config they need, such as Antigravity's `.agents/mcp_config.json` and Copilot's `.github/hooks/` files, and these now land in your user folders. When a step does this, a warning in the output and in dry run names the files.
- More home-directory fixes. `@` file search and hosted search skip private and bulky folders such as `.ssh`, `.aws`, `AppData`, `Library`, OneDrive and package caches, so they no longer offer credential files or run out of time before reaching your own files. The dashboard asks before initializing ctrlyoke in your home directory, even when `~/.ctrlyoke/` already holds your user settings. Once you accept, its `.gitignore` ignores everything in `~/.ctrlyoke/` except your settings, workflows, templates, scripts, agents, skills and MCP registry, so a dotfiles repository no longer sees your run history or trust files. Managed worktrees of a repository rooted at your home directory now stop with a message asking you to set `worktrees.root`, instead of failing on a folder inside the checkout. If OpenCode's completion plugin falls back to `~/.opencode/plugin/`, the step output now warns about it too.
- Summary prior context (`$previous:summary`, `$all:summary`, `priorContextDetail: summary`) now keeps much more of each step: the first 8 KB of its prompt instead of 2 KB, and the last 16 KB of its text instead of 4 KB. Script steps keep the last 4 KB of their output, as before. Summary steps in one prompt now share a budget of 400 KB, about 100k tokens. When that is exceeded, the earliest summary steps are left out whole and marked `omitted="all"`, and the latest is always kept. Steps referenced in full detail don't count toward the budget.
- Copilot CLI's model list now offers **auto**, directly below **None**, which lets Copilot pick a model for each prompt. `--model auto` is accepted for the Copilot harness too.
- Claude hook settings files (`.ctrlyoke/temp/claude-hook-settings-*.json`) left behind when VS Code was closed or reloaded with a Claude terminal still open are now deleted after 24 hours, like ctrlyoke's other orphaned temp files.
- Clicking or tapping into a branch or worktree directory field now opens its list of suggestions right away, so you can pick a branch without typing first. Moving into the field with Tab still leaves the list closed.
- A harness CLI you install while VS Code is open is now found when you click **Retry**, without restarting VS Code. Installers such as agy's add a new folder (`~/.local/bin`) to your shell profile or Windows user `Path`, which VS Code never saw, so detection kept failing. Retry now reads `PATH` the way a new terminal would and adds any new folders before checking again. When it finds a harness that was missing at startup, it also loads that harness's model list. **Retry** also checks every supported CLI, not only the selected harness. Its message names the harnesses it found, or says that none was found, instead of "Harness detection retry completed" whatever the outcome. The **No CLI coding agent is available** panel has a **Check again** button that does the same and disappears once a harness is detected.
- Branch suggestions now show each branch's upstream status the way posh-git does (`≡` in sync, `↓` behind, `↑` ahead, `×` upstream gone) and how long ago its last commit was, instead of "Existing branch" on every row. Worktree directory suggestions show the directory's full path on a second line in the list, instead of in a separate box beside it.
- On OpenCode 2.4, a headless step's `stop` and `error` hooks now finish before the step ends. OpenCode 2.4 exits without waiting for them, so they used to finish after the next step had started, or after the run had ended. Their `timeoutSec` still applies.
- `ctrlyoke server` no longer exits when a folder in the workspace can't be watched, for example because of a permission error or because the system ran out of file handles. It logs a warning naming the folder and the error code, and keeps watching everything else.

## [0.9.0] - 2026-11-22

### Added

- Every published version of the license, Enterprise Terms, Privacy Policy and Data Processing Agreement now has a permanent page on ctrlyoke.dev, such as [ctrlyoke.dev/terms/2.2/](https://ctrlyoke.dev/terms/2.2/), listed under **Version history** on each current page. The Enterprise checkout links the exact versions you accept.
- A [Known issues](https://ctrlyoke.dev/docs/troubleshooting/known-issues) page in the docs lists harness CLI problems ctrlyoke cannot fix. It starts with agy's `auto` sandbox refusing workspace writes on Windows.
- A pending step's menu has **Move to Editor**, which puts the step back in the prompt editor and removes it from the queue, and **Send as Steer**, which sends its prompt to a live session instead of running it as a step.
- **Settings → Templates** has a **Community templates** column, beside your template defaults on wide screens. **Browse community templates** lists the [community template library](https://ctrlyoke.dev/docs/workflows/templates#community-templates), and **Install to User** or **Install to Workspace** copies a template into that scope. A badge on each row shows every scope a template is installed in, and **Uninstall** removes the copy in the selected scope after asking, keeping its saved values unless you choose to clear them. Nothing is downloaded until you choose to browse. Each listed template links to its source and to a form for reporting a problem with it. Each download is checked against the workflow schema before it is written. Templates can name their `author` and `tags` in `_templateMeta`.
- The prompt editor's right-click menu has **Recent Prompts**: the last 15 prompts you ran, queued or steered, in any workflow, ready to load back into the editor. Unsent text the editor replaces is kept there too.

### Changed

- ctrlyoke is now licensed under version 2.4 of the [ctrlyoke Commercial License](https://ctrlyoke.dev/terms), effective November 22, 2026. Version 2.4 gives you 30 days after written notice to cure an accidental breach of the license-check, Pro use, or trial rules, by stopping the use or getting a Pro license, without paying for past use. Only deliberate circumvention or knowing violations end the license immediately. Contributing as a volunteer to a public open-source project no longer makes the company behind it count as your organization, unless it pays or engages you for that work. Version 2.3, published on November 21, 2026, made the earlier changes in this entry. Disputes go to the courts (Texas law, Austin venue, with small-claims and consumer protections) instead of binding arbitration. The built-in templates, documentation examples, and schemas are now licensed under MIT-0 (`LICENSE-MIT-0`), including their copies in earlier releases. The competitor restriction now covers reusing ctrlyoke's code in, or building ctrlyoke into, a competing product, not using ctrlyoke as a development tool. The license also adds a risk notice for AI tools and automated actions, express exceptions to the liability limits, and a fault-based indemnity from business users. The Enterprise Subscription Terms (1.1) and Privacy Policy (1.7) were updated to match. Copies obtained earlier stay under the version they came with unless you adopt a later version.
- The [Privacy Policy](https://ctrlyoke.dev/privacy/) is now version 1.8. A new [section 3.6](https://ctrlyoke.dev/privacy/#36-contributions-and-contributor-license-agreement-records) covers the information we receive when you contribute to the ctrlyoke repository, and the Contributor License Agreement records we keep. Contributors now accept the CLA by email to `licensing@ctrlyoke.dev` instead of through the CLA Assistant bot (see `CONTRIBUTING.md`). Pro and Enterprise checkouts record `privacy@1.8`.
- Sending a prompt no longer erases the dashboard's other saved state, such as unsaved file edits in the workspace viewer. Before, that state could be lost if the panel reloaded before it was next saved.
- An output line's start time, duration and step no longer pop up as a tooltip wherever the pointer rests. Right-click the line and open **Details** to see them, and choose one to copy it.
- Tested with Copilot CLI 1.0.114, Claude Code 2.1.330, Codex CLI 0.171.0, OpenCode 2.3.2, Qwen Code 0.28.4 and Antigravity CLI 1.5.14. Antigravity 1.5.14 still has the [`auto` permission mode known issue](https://ctrlyoke.dev/docs/troubleshooting/known-issues#antigravity-auto-sandbox) on Windows.
- The collapsed terminal session rail no longer lets its scrollbar cover the session entries when more terminals are open than fit. It hides the scrollbar and shows up and down chevrons at its edges, like the Settings tab rail.

## [0.8.0] - 2026-11-19

### Added

- Headless Claude Code and Qwen Code steps can ask the dashboard to approve tool requests with **Allow once** or **Deny**, including an optional denial message. Requests with no connected dashboard or no answer before the timeout are denied.
- Headless Codex command, file-change and additional-permission approvals now follow `toolPermissions.headlessApprovals`; **Deny** remains the default, and **Ask** routes requests to the dashboard.
- Headless OpenCode 2.3.0+ steps can route one-shot tool approvals to the dashboard and inject **Send Steer Message** into the active turn. OpenCode 1 and earlier OpenCode 2 versions keep auto-rejecting headless approval requests.
- Send Steer Message now works during headless Claude Code, Codex CLI, Qwen Code and Antigravity steps: Claude and Codex receive the message in their current turns, while Qwen and Antigravity queue it after their current turns.
- **End Step Early**, on a running step's menu or the final step's menu, ends a headless Claude, Codex or Qwen step's current turn while preserving the partial output and completing the step without stopping the workflow.
- **Send Steer to Step**, on a step's menu or the final step's menu, sends the prompt editor's text as a steer message to that step's live session.
- Codex headless approval requests use the configured timeout directly because app-server has no client-side timeout. Optional denial messages remain in the dashboard approval card because Codex's approval responses cannot carry them to the model.
- The `workflow_status` MCP tool lists the workflow's condition presets under `metadata.conditionPresets`, with each preset's name, script preview, required params and retry limit. Before this, an orchestrator agent had no way to see which presets it could attach, and could queue steps without the `committed` gate a loop template declares. `append_step` now warns when it adds a sequential step with no end condition while the workflow declares presets, and its unknown-preset error lists each preset's params.
- The workflow properties panel shows whole-value variable placeholders as read-only chips with their current value and a Clear action. Model, agent and skill dropdown validation leaves unresolved placeholders alone, and step names resolve from the workflow's vars in the run view.
- Every dashboard picker and checkbox for a typed variable field—harness, model, execution mode, resume session, prior-context detail, compare source, operator, ignore case, condition and script-step On Pass/On Fail, On Error and step enabled—shows a whole-value placeholder as a read-only `{{name}} → value` chip with Clear, in the workflow properties panel, the prompt properties drawer and the script step editor. Timeout, Max Retries, Retry Delay and Max Steps inputs accept a typed `{{name}}`, and saving a step keeps an authored `enabled` or `ignoreCase` placeholder instead of rewriting it.
- Dry Run lists every substituted field with its authored text next to the value it shows, including the worktree branch, base, directory and setup command, and reports a variable substitution failure as a blocker instead of failing the whole preview.
- Dispatch `value` fields—including execution mode, timeouts, comparison rules, condition actions and error policies—accept whole-value variables and validate against their original schema before execution, whether they are set on a step, on `finalStep`, at the workflow root or as a settings default. `--dry-run` reports invalid substituted values with exit code 2, and unused `--var` values warn on stderr.
- A step whose dispatch variable fails substitution now fails before it launches a harness, script, hook or pre-condition, shows the field, variable and value on the step, and follows the step's `errorBehavior` (retry, continue or stop). A failing `errorBehavior` field falls back to the workflow-level policy, then the built-in stop, and a failing parallel member no longer fails its whole group. Run-start failures stop a start or continue before any lock, secret approval or worktree work.
- Run-start `harness`, step `enabled`, and `maxSteps` values can use whole-value workflow variables; substituted values are coerced and checked against their original schema rules before startup, and resolved once per run start or continue.
- Dispatch text fields for step labels, expected values, shells, agents, skills, string session IDs and prior-context workflow/run selectors now accept workflow variables.
- Named worktree `branch`, `base` and `directory` fields accept `{{var}}` values from workflow variables or `--var`; unresolved placeholders fail before Git changes.
- `errorBehavior.onError: retryPhase` (**Retry Failed Phase** in the dashboard) retries only the phase of a step that hit an internal error. An end condition that couldn't run is run again on its own, without another AI call, and a prompt whose harness failed is sent again without re-running the pre-condition. `onError: retry` still re-runs the whole step.
- A new **Auto** permission mode (`toolPermissions.mode: auto`, shown in the picker as **Auto (harness judges each request)**) turns on each harness's own safety judge: Claude Code's auto mode, Copilot's assisted approval, Codex's auto review, Qwen's auto approval mode and Antigravity's auto agent mode. Denied tools stay blocked, and allowed tools are pre-approved without limiting what else runs. OpenCode, interactive Copilot and harness versions too old for their judge run with Custom permissions instead and show a warning. On Codex, Auto can be wider than Custom, because the reviewer may approve escalations out of the sandbox.

### Changed

- Tested with: Copilot CLI 1.0.114, Claude Code 2.1.328, Codex CLI 0.170.0, OpenCode 2.3.2 and Qwen Code 0.28.0. Antigravity stays at 1.5.7: on 1.5.12, `auto` permission mode runs commands in agy's sandbox, which refuses workspace writes on Windows (see the note above).
- Dry Run is no longer on the Run button's right-click or long-press menu; use the workflow menu or **Dry Run Step** instead.
- Codex `custom` and `allowAll` steps now pin the manual approval reviewer, so a user-level automatic reviewer cannot silently take over their sandbox escalations. Copilot's permissions guide now warns that its global assisted default also affects interactive `custom` steps.
- Unresolved variable placeholders now warn even when a workflow has no `vars`; agent-supplied condition-preset parameter values remain literal instead of expanding as workflow variables; Dry Run secret grants now match the real run by scanning authored prompt text.
- The `--var` help, workflow schema and variables guide now list the fields supported by variable substitution. Dry Run shows the resolved worktree setup command.
- Variable placeholders in script, environment, hook command and worktree setup text now substitute even inside fenced code blocks; prompt text remains protected inside fences.
- The dashboard's Timeout, Max Retries, Retry Delay and custom limit inputs for variable-capable fields are text fields with a numeric keyboard instead of spin boxes, so they can also take a `{{name}}`.
- The dashboard's Dry Run now resolves run-start fields (`harness`, `enabled`, `maxSteps` and worktree selectors) and checks dispatch fields the same way a run does, so its plan and compatibility diagnostics use the substituted values.
- A nonexistent or non-directory `--cwd` now fails with a usage error instead of returning empty results.
- A workspace settings file that sets `auto` over a different user permission mode, or a custom allow list not covered by the user's auto allow list, now asks for workspace-settings trust.
- Every page in Settings, Workflow Properties and Prompt Properties now opens with a title, and the section headings that repeated it are gone. Workflow Defaults pages are named after their Workflow Properties page (for example **Validation Defaults**), the Harness page is titled **Harness Setup**, and the General tab's first section is now **Workflow Files**.
- In the dashboard's **On Error** menu, `retry` is now labelled **Retry Step**, to set it apart from the new **Retry Failed Phase**. Workflow files still say `retry`.
- A named worktree's `setup` command now runs at the start of every run, not only when ctrlyoke creates the worktree, so a dependency change pulled or merged into the branch since the last run is installed before the first step. Resuming or continuing a run whose setup already succeeded doesn't run it again. Omit `setup` if you don't want it to run. Managed worktrees are unchanged.
- The **View N changes** links in the output toolbar and on step headers now stay visible while a run is executing, counting the files changed so far, instead of being hidden until the run stops or pauses. The changes dialog they open lists what's known so far but disables undo and redo until the run stops or pauses, and says that files changed by shell commands or scripts appear only when their step finishes. The extension now also refuses an undo or redo of a run that has a step in flight.
- The Schedule view and Scheduled section name the timezone used for schedule times when it differs from the viewing machine's timezone.
- Editing a schedule on another machine now keeps its recorded timezone, so saving without changing its wall-clock values does not move its runs. The Schedule view validates and previews those times in that zone; an explicit switch action reinterprets the unchanged wall-clock values in this machine's zone.
- The Advanced Permissions settings tab is gone: **Trusted External Roots** and **Offer trust for untrusted file links** now sit below the sandbox settings in Settings → Workflow Defaults → Permissions, matching the workflow Permissions tab, and the per-harness permission notes it carried are covered by the harness and permissions docs. Workflow Defaults → Permissions also no longer lists which harnesses support Allowed Tools and Denied Tools, and warns only when a harness cannot enforce them. That warning now names each such harness with its own reason (today only Codex, for Allowed Tools), and the workflow Permissions tab reports Codex's deny list, which enforces MCP tool entries, as partly enforced rather than ignored.
- Settings has fewer tabs. Queue's limits are now part of **Execution**, and **Close terminal on completion** and **Reuse running terminal** moved from Execution to **Terminal**. A new **Advanced** tab holds run retention and Run History (including Recently deleted), prompt temp files, ctrlyoke's MCP mode, the Coordination settings and board, and diagnostic logging, which leaves General with editor, output and accessibility preferences. **Browser dashboard theme** moved from General to **Server**, above Icon Colors. Setting keys are unchanged.
- Commit-message skill commands now use matcher-compatible paths on Windows so Qwen's narrow shell allow rule matches while staying limited to that command.
- Antigravity's Windows Auto sandbox may refuse workspace writes from approved shell commands; Copilot's interactive Custom mode inherits a global Assisted setting, while headless ACP continues to forward approval requests to ctrlyoke.
- Headless permission warnings now account for dashboard approval requests, and steering a headless step no longer repeats the execution note in the user's message receipt.
- OpenCode 2.3 headless output now includes child-session tool calls from its plugin sidecar, attributed to the matching subagent.
- A saved template variable value that equals the template's current default is now kept in your settings and stays listed under **Saved variable values**. Before, saving it removed it, so the row disappeared and the value stopped applying once the template's default changed. Choosing a variable in **Settings → Templates → Add value** now saves it straight away with the template's default; before, the row was only saved once you edited it.
- Every option in the **Tool Permission Mode** picker now has a one-line summary under its name, with the full explanation in its tooltip. Option summaries in dashboard dropdowns are no longer cut off at 120 characters on wide panels; they fill the available width.
- A harness error while sending an end-condition retry prompt now follows `errorBehavior`: `retry` restarts the whole step from its pre-condition in a fresh session, while `retryPhase` retries the prompt in its existing session when available.
- Dashboard terminals now use VS Code's terminal font (`terminal.integrated.fontFamily`), falling back to the editor font when that setting is empty, as VS Code's own terminal does. Browsers connected to the ctrlyoke server get the same font. The size still comes from ctrlyoke's `terminal.fontSize` setting.
- Every device showing a workflow, such as VS Code and a browser, now shows the same terminal tabs. Closing a terminal on any device closes it on all of them; before, the other devices kept it open as an ended terminal. An ended terminal stays open on every device until someone closes it, and a device that opens the workflow later gets the ended terminals too, with their recent output.
- Headless Copilot CLI 1.0.112 and later now uses ACP for queued steering and dashboard tool approvals. `auto` permission mode stays on Copilot's existing assisted-approval path.
- Headless steps on Claude Code, Qwen Code, Copilot CLI, Codex CLI and Antigravity now receive generated prompt sections inline on stdin. Set `execution.inlineGeneratedPromptOnStdin` to `false` to use categorized temporary files and references instead.
- Headless Codex 0.146.0 and later now runs through `codex app-server` JSON-RPC, while older versions keep using `codex exec`. The rollout log remains the source of headless Codex output.
- With more than one live harness session, such as in a parallel group, the Run menu lists one **Steer Step N** item per session instead of a single **Send Steer Message** that went to the session selected in the terminal rail, so every running step can be steered.
- A headless step ends when its turn ends, even if the model left background tasks running. Ending the turn closes the harness process, which stops those tasks, and the step's output notes any task that had not finished.
- In headless Qwen Code steps, Qwen's agent tool no longer lists the available subagent types, because the step now runs in Qwen's SDK mode (needed to answer approval requests). Built-in, user and project agents still run when the prompt names them; without a name the model often starts a background `fork` instead. See [Subagents in headless steps](https://ctrlyoke.dev/docs/harnesses/qwen-cli#headless-subagents).

### Fixed

- The statusline wrapper now reads settings with the same JSONC rules as the extension, including comments, trailing commas and a leading BOM. Invalid project settings stop cwd ancestor lookup, and settings from a newer schema still disable the statusline.

- An interactive step that finished just as VS Code briefly stalled no longer loses its reply. ctrlyoke could stop reading the harness's session log before the last record arrived, so the step showed no token count or context-window gauge, and its reply appeared later as a follow-up.
- A step's context-window gauge now reflects the latest follow-up turn, such as a resumed background task, after the dashboard reloads, not only while it is open. A step whose reply arrived only as a follow-up now shows its context window too.
- Dashboard terminals that are already open now switch to a new VS Code color theme or editor font when you change it, instead of keeping the old one until a new terminal opens.
- In VS Code 1.147 and later, dashboard terminals no longer draw tiny, widely spaced text without bold. A Chromium change in that release made the terminal's GPU renderer fall back to a 10px sans-serif font.
- A dashboard that reconnects, such as a browser tab returning from the background, no longer shows terminals as running after they ended while it was disconnected, or keeps terminals that were closed meanwhile. Ended terminals now show as ended and stop accepting input, and closed ones disappear.
- A shell terminal that ends now shows the same "Process closed" banner as an AI terminal, and a terminal in the collapsed rail is dimmed once it ends.
- Qwen Code headless steps no longer hang when an unlisted tool needs approval. They now start stream-json SDK mode with `initialize`, send the prompt over stdin, and deny approval requests with an explanation.
- Qwen Code subagent output no longer stops early. ctrlyoke sometimes stopped reading a subagent at the record holding its reasoning, just before its tool call, so the subagent's commands and later output were missing from the step. It now waits for Qwen to mark the subagent finished.
- The dashboard no longer runs out of memory and turns gray when a long run streams output while its panel is hidden or its window is covered, minimized or on a sleeping display. Before, every VS Code window showing ctrlyoke went gray at once and stayed that way until reloaded.
- CLI usage errors now keep the documented JSON envelope for rejected option values, invalid choices and missing required options; `run --json` usage failures use the run-result shape.
- MCP condition presets now cap caller retry overrides at the effective budget authored by the preset, including retry-action defaults.
- Compatibility analysis now warns when `auto` permission mode falls back to `custom` for an old or undetected harness CLI version.
- Continuing a stopped, failed or appended named-worktree run now uses its recorded directory and branch, even after defaults change.
- Path-form named worktree directories now enforce the placement guards for the source checkout and linked worktrees, including symlinked paths and paths that contain either.
- The workflow properties panel and Settings now describe named worktree setup as running at the start of each run, while managed setup remains tied to creating a worktree.
- A prompt step that recovers from an end-condition error through `onError: retryPhase` keeps its completed AI attempt in run output instead of reporting it as failed.
- `ctrlyoke run --json` now reports end-condition actions and resolved comparison details.
- Settings `defaults.secrets` now appears in secret approval and check flows, grants script steps consistently, and is included in run export redaction.
- CLI coordination tools now work from a running workflow final step in skill mode, without assigning it a queue-step or parallel-group position.
- The Schedule view's **Next run** preview, its default **Once** time and its check for a schedule with no future runs use the host's timezone instead of the browser's. Before, a hosted dashboard in another timezone previewed a different time than the one that ran, and could refuse a valid one-shot time or accept one already past.
- In a synced state home, a schedule saved on another machine is read in that machine's timezone, which ctrlyoke now records with the schedule. Before, a machine in a different timezone worked out its next run in its own timezone whenever the owner wasn't running, and could drop a **Once** or **Until** time that fell in its own daylight-saving gap as invalid, deleting the schedule from the shared history the next time it wrote to that workflow.
- Undoing or redoing a skipped step now keeps its Skipped status.
- The collapsed steps sidebar's context menu now offers **Discard Continuation**.
- On narrow screens, where Workflow Properties opens as a drawer, closing and reopening it now returns to the tab you were on instead of **Harness**. The last tab is also remembered after the dashboard reloads.
- Copilot CLI 1.0.114 subagent commands are attributed to their spawn card again. That release tags a subagent's events with an `agentId` instead of `parentToolCallId`, so its commands showed as the parent's; ctrlyoke now reads either form.

## [0.7.1] - 2026-11-13

### Changed

- With `worktrees.root` set, a new named worktree whose `directory` is a bare name is created in a folder for its repository, `<worktrees.root>/<repository>-<hash>/<name>`, instead of directly in the shared root. Two repositories can now both use `directory: bug-fix`. Existing worktrees are still found by name where they are. Without `worktrees.root`, nothing changes.
- `ctrlyoke-mcp --tool` refuses a flag given more than once, instead of using the last one.

### Fixed

- When Qwen Code commit message generation submits through the commit-message skill, the run may now run only that skill's exact command. Before, its allow rule also matched other `node` commands, such as `node -e "<code>" --tool submit_commit_message`.
- On Antigravity, a `write(<path>)` or `edit(<path>)` allow rule with a relative path or glob, such as `write(src/**)`, allows writes again, as it did before 0.7.0. Since 0.7.0 it was passed to agy as `write_file(src/**)`, which agy was never shown to honor, so writes could be refused. Only an absolute path limits writes to that path, as 0.7.0's notes describe.
- On Qwen Code, a `write(<path>)` or `edit(<path>)` allow rule no longer allows every write. Qwen Code can't limit a headless write to one path, so the rule is now skipped with a warning and that write stays denied. Allow `write` or `edit` to allow writes.
- Workflow schedule filters and clock tooltips use the next occurrence that can still fire.
- MCP `edit_step` refuses prompt-only fields when editing a script step.
- Errored end-condition verdicts show the configured action after retries are exhausted, and `ctrlyoke run` parallel-group tallies count a member as failed when its end condition fails or errors.
- Pasting an image at the start of a plain YAML prompt in the workspace viewer keeps the workflow valid.
- Legacy PWA push subscriptions are matched to their project when the hosted dashboard opens, and Push notifications are documented as project-scoped.
- Fork PR branches without remote-tracking refs are classified as PR worktrees and cannot be included in two-way Sync.
- Continuing a named-directory run preserves its recorded comparison base instead of relabeling it with the run-start commit.
- Bare named-worktree directories and completions no longer match the repository's main checkout.
- Cron schedules no longer return a past occurrence or spin the scheduler during the repeated fall-back hour.
- Editing a schedule while its scheduled run is starting no longer lets the old occurrence replace the new timer.
- Saving a schedule or completing a recurring run clears the previous missed-run note.
- **Reply to Step** works again when the editor is collapsed. The editor used to expand without the reply's session and settings, because reopening it restored an older saved draft over the reply.

## [0.7.0] - 2026-11-12

### Added

- Named worktrees can keep one long-lived directory with `worktree.directory` and check different branches into it; a clean directory switches to the requested branch and keeps its setup state. A new bare-name directory is created as exactly `<worktree root>/<name>`, with no hash suffix. The dashboard Directory field suggests your existing linked worktrees.
- Settings → Worktrees offers **Update from** for PR branches and compares their status with their configured upstream.

### Changed

- **Tested with the latest harness CLIs.** The compatibility docs' "Tested with" row now lists
  Copilot CLI 1.0.110, Claude Code 2.1.323, Codex 0.167.2, OpenCode 2.2.7, Qwen Code 0.27.2 and
  Antigravity 1.5.7.
- Workspace-scope `defaults.worktree` values with a path-form `directory` now require approval, since they choose where ctrlyoke creates a worktree.
- A branch-derived named worktree path that now belongs to a different branch reports the occupied path and suggests selecting it with `directory`.
- PR branches no longer offer two-way **Sync** or appear in **Sync All**, avoiding merging unreviewed PR work into the source checkout.

### Fixed

- On Antigravity 1.5.7, `custom` and `allowAll` tool permissions limit commands again. agy 1.5.7 starts in its new `auto` mode, which runs any command it judges safe even when no allow rule matches it, so a command chained to an allowed one (`echo x && node …` under `shell(echo:*)`) ran. ctrlyoke now starts agy in its default mode.
- Dashboard file references now use the shared quoting rules, so paths with colons and top-level filenames remain intact.
- CLI file edit diffs now skip patch metadata, deduplicate structured hunks, and normalize mixed line endings.
- Undo/redo no longer loses a "No turn started" status.
- Commit message generation without ctrlyoke's MCP server (`execution.ctrlyokeMcpMode: "skill"`, or the retry after an MCP run that submitted nothing) now works on Copilot CLI and Antigravity. Their permission rules couldn't allow the skill's `node` command, so the run always failed. On Copilot CLI, Claude Code, OpenCode and Antigravity, the harness now writes the message to one file that is the only file the run may write. Codex and Qwen Code still use the skill.
- A `write(<path>)` or `edit(<path>)` allow rule with an absolute path now limits writes to that path on Claude Code (as an `Edit(//<path>)` rule), on OpenCode (as a path relative to the workspace) and on Antigravity (as `write_file(<path>)`). Before, Claude Code and OpenCode never matched the path, and Antigravity allowed every write.
- Commit message generation with OpenCode no longer fails now and then because the model's first call to the submit tool came before ctrlyoke's MCP server had connected. The model now retries the call until the tool appears.
- **Paste** in the prompt editor's right-click menu now pastes a clipboard image as an `@` reference, as Ctrl/Cmd+V does. Before, it pasted only text, so an image on the clipboard did nothing.
- With several projects' ctrlyoke servers running on one machine, a push notification now goes only to the PWA installed for the project it came from, instead of to every installed ctrlyoke PWA. A PWA set up before this fix is matched to its project the next time you open it, and until then it keeps receiving every project's notifications.

### Changed

- The workspace viewer's editor now accepts pasted images in a `.prompt.md` file and in the prompts of a workflow file, with Ctrl/Cmd+V or the right-click menu's **Paste**. Like the prompt editor, it saves the image to `.ctrlyoke/attachments/` and inserts an `@` reference to it.
- Workflows can now be scheduled once or with a daily, weekly, monthly or custom cron recurrence. Schedules are set in a **Schedule** view inside the workflow dropdown, opened from a row's clock button or the **Schedule…** context-menu item, and managed in the dropdown's **Scheduled** section; schedules fire while VS Code or `ctrlyoke server` is running.
- The workflow dropdown's pinned **Running** and **Scheduled** sections can be collapsed from their heading, and the dashboard remembers which ones you collapsed. These sections and the dropdown's filter row now slide open and closed instead of appearing at once. When both are expanded each takes at most 30% of the dropdown, so your recent workflows keep the rest.
- The `none` model option is now labelled **None (harness default)** in every model picker, with the note "No model flag is passed". Inside **Inherit (…)** and on the footer's model button it reads **Harness default**. `none` is the out-of-the-box model for every harness, so this is what a new workflow shows.
- The output pane no longer adds status rows for pre-conditions, end conditions and script steps: no "Evaluating end condition: Running …" row before the script, and no "End condition passed (…) → continue" row after it. The script's own output already shows its command, verdict and next action. A status row still appears when a condition could not run at all, e.g. an end condition with no `script`. The CLI output and saved run history drop the same lines. An errored condition's verdict now names the retry that follows (for example "retry 2 of 3"), or the action taken once retries run out.
- A finished script's stats line no longer repeats the duration its verdict line already shows.
- Commit message generation no longer uses the harness's reply text as the message. The message only comes from ctrlyoke's `submit_commit_message` tool. If the harness doesn't call it over MCP, ctrlyoke runs the generation again with the commit-message skill, and if that fails too, generation reports an error and leaves the commit box empty. Before, a reply such as "I couldn't submit the commit message" could become your commit message. With `execution.ctrlyokeMcpMode` set to `skill`, the message submitted through the skill is now used; before, it was ignored and the reply text was used instead.
- A streaming step's header now shows a pulsing dot right after the step label instead of "⬤ Streaming..." at the end of the title, so the step name keeps its room on narrow panes. Hover the dot for "Streaming"; screen readers still announce the step as running.
- Rows in the workflow dropdown and run list now have three lines. The first line holds the workflow name, the run selector (`#3 ›`) and the status. The second shows the step count, how long ago the workflow ran and the terminal and worktree icons. The third shows token usage, cost and run time. Before, all of these shared one line and were cut short on a narrow pane. The schedule, favourite, delete, pause and stop buttons are larger and sit to the right of the second and third lines. Before, on a narrow pane they took up the right half of the first line and squeezed the name. Running rows line up with the rows below them.
- Markdown tables in the output pane and the workspace viewer's Markdown preview now grow to fit their rows instead of stopping at 300px with their own vertical scrollbar. Wide tables still scroll horizontally.
- Fixed status rows sometimes appearing twice after the hosted dashboard reconnected during a run, and two status messages occasionally merging into one row.
- The step properties drawer now reopens on the tab you last viewed, including after switching steps or reloading the dashboard. Before, it always opened on **Harness**.

## [0.6.0] - 2026-11-10

### Changed

- **A step with no model now runs the harness's own default model.** When neither the step, the workflow nor [`defaults.models`](https://ctrlyoke.dev/docs/reference/settings#defaults-models) names a model, ctrlyoke passes no `--model` flag, so each CLI uses the model from its own configuration, which is always one your account can use. Before, ctrlyoke pinned one model per harness. Copilot's pin, `claude-sonnet-4.6`, is no longer served, so every Copilot step without a model failed. If you relied on the old pins, set `defaults.models` to them: `sonnet` for Claude, `gpt-6-luna` for Codex, `opencode/big-pickle` for OpenCode, `qwen3.5-plus` for Qwen and `gemini-3.8-flash-medium` for Antigravity. Antigravity's own default can be Claude Sonnet, whose small quota one long workflow can use up for about a day.
- **Tested with the latest harness CLIs.** The compatibility docs' "Tested with" row now lists
  Copilot CLI 1.0.108, Claude Code 2.1.322, Codex 0.167.0, OpenCode 2.2.7, Qwen Code 0.27.1 and
  Antigravity 1.5.4.
- Step headers in the output pane are now always one line, shortening a long step name or model name with `…` (hover the title for the full text); a narrow pane shows the harness and model only in that tooltip. A pinned step header shows one prompt line instead of two, so it never takes more than two lines, and its bottom border is thicker. When space runs out, the **View N changes** link on a step header, a parallel group header or the output toolbar now shortens to **View N**, then to just the count, then to just the diff icon, instead of being cut off mid-word. On a step header the step name shortens before the link does. In a very narrow dashboard the header hides its Undo and Redo buttons (their keyboard shortcuts still work) so Search and Settings stay on screen.
- Workflow failure notifications now include the failing step and reason, with one completion notice per stop; the CLI also keeps stopping reasons on stderr and in its JSON `error` field, and the duplicate error popup is gone.
- Failed workflow step rows now show the failure reason when the workflow stops, as well as when it continues after the failure.
- Copilot and Antigravity headless session errors now fail the step even when their CLI exits successfully; externally signalled process kills now follow `errorBehavior`.
- Interactive Claude, Copilot and OpenCode failures now show the harness's own error text.
- OpenCode: a headless step now attaches the prompt files ctrlyoke writes for it with `--file`, so OpenCode puts their contents into the first message and the model no longer spends tool calls reading them. Workspace files the prompt references are still read by the model.
- Codex: an interactive step that hits an API error now fails with Codex's error text instead of waiting forever.
- Qwen: an interactive step now fails with Qwen's error text on an API error Qwen never retries (HTTP 401 or 403) instead of waiting forever. Other API errors, which Qwen may retry, still wait for the process to exit or for `maxPromptTimeoutSec`.
- Antigravity: interactive and headless steps that hit an API error now fail with agy's error text. Before, an interactive step completed as if the turn had succeeded, and a headless step failed as an unexpected process exit.
- Claude: a failed interactive turn (`StopFailure`) now shows the provider's error text instead of an error category such as `unknown`.
- A missing command or externally killed script now counts as "could not run" and follows `errorBehavior`; an errored script step with `onError: continue` remains visible as failed while the workflow continues. The CLI now folds the error action into the script verdict instead of printing a second error line.
- A decision hook that cannot start, times out, is killed, or exceeds its output limit now records a visible error and falls back to the harness's normal permission prompt instead of silently allowing; partial output is discarded.
- Workspace settings approval prompts now show the complete value, including commands, arguments and environment variables.
- A shell opened from a workflow's **Terminal** tab now starts in the worktree that workflow runs in, the same folder its steps and scripts use, so you can resolve a merge or check `git status` there without changing directory. Workflows without a worktree still open shells in the workspace folder.
- The output copy commands now say what they copy. In the output pane's right-click menu, **Copy All** is now **Copy All Responses**, **Copy Step Output** is **Copy Step Response**, and **Copy Full Output** is **Copy Step Transcript**. In the step menu, **Copy Output** is now **Copy Response** and **Copy Full Output** is **Copy Transcript**. The **Copy output** button at the end of each step is now **Copy response**. On a script step, which has no assistant response, the same commands read **Copy Output**, **Copy Step Output** and **Copy output**. Hover any of them to see what it includes.
- **Export Output** has a **Copy to Clipboard** button that copies the same markdown, with the options you chose, instead of saving it to a file.
- The **Permissions** tab of the workflow and step properties is reordered: **Sandbox**, **Sandbox mode**, **Trusted External Roots** and **Secrets** come first, then **Tool Permission Mode** directly above the **Allowed Tools** and **Denied Tools** lists it controls. Workflow **Sandbox mode** stays visible when sandboxed steps inherit it or the workflow has an authored mode. Settings → Workflow Defaults → Permissions still always shows it.
- Step durations in **Copy Metadata**, in exported Markdown and on script verdict rows now use the same clock format as the rest of the dashboard (`2:30`, or `0:07.4` under a minute) instead of `150.0s` or `150s`. Exported Markdown labels it `Duration:`. Screen readers hear a script verdict's duration in words, such as "2 minutes 30 seconds".
- **Qwen: a model missing from Qwen's settings now fails the step before Qwen starts.** Qwen Code 0.27 runs its default model, with no error, when the requested model isn't listed under `modelProviders` in its `settings.json`, so a step could silently run, and be costed as, the wrong model. ctrlyoke now checks the model against Qwen's system, user and workspace settings first. When those list no models, a step that Qwen ran on a different model finishes with a warning naming both. See [Model selection](https://ctrlyoke.dev/docs/harnesses/qwen-cli#model-selection).
- The [compatibility page](https://ctrlyoke.dev/docs/harnesses/compatibility) now lists Claude's **Error** hook as partially supported. When Claude Code rejects a request before a turn starts, for example for an unknown model, it exits without waiting for the hook, so an `error` hook that takes more than a moment can be cut off. The step still fails with Claude's error message.
- Qwen steps now always get absolute file paths, as OpenCode and Antigravity steps already do, whatever `ui.useAbsolutePathReferences` says. Some Qwen models resolved a relative path such as `.ctrlyoke/temp/...` against the wrong folder and never read the step's prompt.

### Fixed

- Secret and trust commands now show the parser's reason when a workflow file cannot be loaded.
- Workflow failure notifications now identify the failed queue step or final-step pass, including failures where the execution cursor has advanced.
- `history show --attempt` now numbers attempts across resumed executions, matching `history steps` and run JSON; selecting or paging one attempt returns only that execution.
- Secret commands now honor `--json` for success and failure results, including non-interactive secret-grant approvals; CLI integer flag errors now use consistent wording.
- Hosted full-diff downloads now redact secrets like the on-screen diff, and saving a workspace file preserves its permissions.
- OpenCode now leaves the model unset when its default is `none`, including for a step model without a `/` or an empty model value. OpenCode then uses the model from its own configuration instead of unexpectedly falling back to `opencode/big-pickle`.
- Single-step workflows now suggest unknown-property corrections for the authored step kind and warn when a key belongs to the other kind.
- Dashboard undo and redo now preserve executed steps after a run stops.
- Concurrent MCP coordination calls now share one participant registration, so parallel claims and notes use the same identity and claims can be released.
- Split project history is now recovered when a repository is opened through a differently named symlink, and workspace-mode definition anchors from older path keys are merged without replacing newer anchors.
- Recovering an expired file-history listing now keeps its previous length and loaded rows while every page reloads in order, preserving the scroll position without duplicate rows.
- Parallel-group failures now keep the failed member's message and error icon on the correct row, including after the group is rewound for retry.
- Output from a finished step's open terminal, such as the reply to a follow-up message, is now labelled with its step when it appears below a later step's output. Before, follow-ups on several sequential steps' terminals all appeared at the bottom of the output with no step label, so they looked like more output from the last step.
- Resuming a run (or `ctrlyoke continue`) after a parallel group member's failure stopped it now runs the group again: the failed member, and any member cancelled or left unfinished, runs as a new attempt, while members that succeeded keep their results. Before, the continuation started after the group, so the failed member was never retried. Before resuming, you can now edit or disable a failed member from the dashboard or with `ctrlyoke step edit`, as you can a failed step outside a group; like that step, it can't be removed or moved, because it has recorded attempts. Members that succeeded stay locked.
- Run history now follows a project's real path, so a repository opened through a symlink (such as `/tmp` on macOS, a symlinked `~/dev`, or `--cwd` typed with a symlinked path) shows the same history as when it is opened directly. History that an earlier version filed under the symlinked spelling is moved to the shared location the next time the project is opened; if both spellings already have history, the one with the most recent run is kept and the other is left where it was. `ctrlyoke history relink` now finds history when `<oldPath>` is typed through a symlink, and relinks to a location that `cd <newPath>` will use. If you open a project through a symlink, its hosted dashboard link changes once, so open the new link from VS Code.
- Managed worktree runs: the auto-commit at the end of a run now waits for your commit hooks however long they take. Before, a `pre-commit` or `commit-msg` hook that ran over 5 minutes was killed, and the run's changes were left uncommitted in the worktree instead of landing.
- Claude: Amazon Bedrock and Google Vertex AI model IDs (such as `us.anthropic.claude-sonnet-4-5-20250929-v1:0` or `claude-sonnet-4-5@20250929`), Bedrock inference-profile ARNs, and older IDs such as `claude-3-5-sonnet-20241022` are now passed to Claude Code as written. Before, any ID naming a Claude family was quietly replaced by its alias (`sonnet`), which dropped the pinned version, and an ARN was replaced by your default model.
- OpenCode: a question option whose description has more than one paragraph now shows all of it as the description. Before, every paragraph after the first appeared in a preview block meant for ASCII mockups. A description followed by a mockup still shows the mockup as a preview, as it already did for Qwen.

- Claude, Copilot and Codex: when a harness's default model is `None`, a step with no model, or with one the harness doesn't recognise, now runs with no `--model` flag. Before, ctrlyoke passed `--model none` and the step failed. The `ctrlyoke` CLI, which doesn't look up Claude's model list, now passes an unlisted Claude model through as written instead of swapping in your default, as it already did for Copilot and Codex.
- Prompt completions now open in the same places in VS Code and the dashboard, and only for references ctrlyoke resolves. The dashboard no longer offers `/skill:` and `/mcp:` tokens after `./` or inside a URL. VS Code no longer offers git changes for a home path such as `~/Documents`. In a JSON workflow edited in the dashboard, `@\"my dir/` now completes file paths. The dashboard also accepts `#` references with non-ASCII names.
- The workspace viewer's commit history, file history and changed-file lists (for a commit, a stash, or staged and working-tree changes) now keep loading when you scroll after leaving them idle for a few minutes. Before, the rows that hadn't loaded yet failed, and their **Retry** button kept failing until you refreshed the whole list.
- With `execution.ctrlyokeMcpMode` set to `skill` and `storage.runHistoryLocation` set to `workspace`, the ctrlyoke tools now find the run they were called for. Before, they looked in user-scope history and reported that the run file no longer existed. They also now use your `queue.maxSteps` and `queue.maxParallelSteps` settings in that mode, not the built-in defaults.
- Screen readers now announce when a step ends without starting an AI turn.
- External-roots trust prompts now display workspace-supplied control and directional characters as visible escapes.
- Workspace language server approval prompts now show the full command, environment and executable settings covered by approval.
- CLI trust prompts now show workspace-supplied control and directional characters as visible escapes.
- Commit-message diffs now keep untracked file hunks separate and report accurate line counts and missing final newlines.
- Workspace viewer Stage, Unstage and Discard now target literal file paths, so bracketed route names cannot affect other files.
- `ctrlyoke run` now checks workflow variables and trust grants before creating
  a workflow lineage, so a refusal leaves no empty history entry.
- Script verdicts now show the effective expected and actual values for valueless comparisons and exit-code fallbacks.
- Unknown-property suggestions now use keys valid for the affected step kind.
- `ctrlyoke history steps` now excludes idle time between retries from
  final-step pass elapsed time.
- Importing a history-only run bundle now flattens authored parallel groups before matching timeline attempts to steps, keeping imported step order, runtime state and history addressing aligned.
- Importing a history-only run bundle now restores per-step completion and attempt timestamps from its timeline.
- `ctrlyoke step edit --prompt` and MCP `edit_step` now reject prompt updates on script steps instead of silently converting them to prompt steps.
- Headless slash commands with arguments are now passed intact instead of having their arguments moved into a prompt file.
- `ctrlyoke run` no longer reports streamed script output as truncated just because the script also wrote to stderr.
- Editing or enabling the failed queue step before continuing no longer lets it be moved, removed or displaced by an inserted step, so its recorded history stays attached to it.
- Exporting a pending run without a Git repository or first commit now creates a view-only bundle instead of failing.
- Script stderr no longer appears as a verdict error; failed worktree setup still includes its stderr.
- `ctrlyoke run` now prints script and condition stdout and stderr as the scripts run.
- Copy Metadata now resolves Sandbox None through workflow inheritance correctly and labels it as None rather than disabled.
- Importing a run bundle now preserves its original completion time and active duration without adding a duplicate terminal event.
- `ctrlyoke rerun`, `continue` and `append` headers now identify the workflow and run being addressed.
- `ctrlyoke run` now stops before dispatching a step when interrupted during startup.
- `ctrlyoke run` now exits with code 5 and writes its final result when interrupted by Ctrl+C or SIGTERM.
- Resuming or continuing an errored run now re-runs the terminal failed step before continuing with later steps.
- **Copy All Responses** (formerly **Copy All**) now copies each step's prompt. Before, the section labeled "Prompt" held the harness command line ctrlyoke ran, not the prompt. Each section is also headed with the step's name when it has one.
- Copying a script step's output from the output pane or the step menu works again. Before, the copy command was disabled and the copy button at the end of the step never appeared, and **Copy All Responses** included the script's command but not its output.
- Saving a step or the final step from the dashboard editor no longer removes its end condition. Before, any end condition that compared output with an operator, or simply passed on exit code 0, was dropped on save, so it never ran.
- MCP step tools now reject numeric session references unless they are integers of at least 1; session resolution safely ignores fractional references. Coordination path claims normalize backslashes before checking containment and conflicts.
- Unknown workflow properties no longer suggest removed or internal fields, or unrelated keys for distant typos.
- CLI validate summaries now count all workflow steps, including parallel
  members and the final step. Dry run guardrails omit the seconds unit for
  unlimited and unknown limits.
- `--force script-timeout` now also applies to workflow-level preconditions and end conditions inherited by steps.
- CLI dry run previews now show the workflow's authored name, or its filename when unnamed.
- Empty or comment-only trust-decision files can now accept saved decisions instead of becoming permanently read-only.
- Copy Metadata now shows live context-window usage while a step is rerunning, and Markdown exports preserve provider-reported token totals.
- Language servers now find the nearest project root marker when a Windows file URI uses a lowercase drive letter, so language features start from the correct folder.
- MCP `workflow_status` and `append_step` now report a step's configured model when it runs on a different harness from the workflow, and its recorded runtime model when available.
- The terminal control bar's **...** button now opens its shortcut menu. Before, the menu opened but was cut off by the bar, so nothing appeared. You also can no longer drag-select the bar's buttons as text.
- On a phone, tapping a terminal control bar key or a shortcut in its **...** menu no longer closes the on-screen keyboard. The terminal keeps focus, so the layout stays put. If the keyboard closes anyway, the menu closes too, instead of being left where the bar used to be.
- On a phone, tapping a terminal control bar key while the keyboard is closed no longer collapses the prompt editor. Only tapping into the terminal itself, which opens the keyboard, collapses it.
- On an iPhone or iPad, dropdown menus such as the terminal control bar's **...** menu now open above their button when the on-screen keyboard leaves no room below it. Before, they opened downward behind the keyboard.
- On an iPhone or iPad, long-pressing to open a context menu no longer selects the text of the menu's items and shows the system Copy / Look Up callout. The same applies to every dropdown and picker list.
- Capturing a custom terminal shortcut by pressing keys now works for Shift+Enter and other modified Enter, Tab, Backspace and Space presses, Ctrl+Shift+letter, Ctrl+Space and Ctrl+`[` `\` `]` `^` `_`, and F1 to F12. Before, those presses were ignored. Shift, Ctrl or Alt with Home, End, Page Up, Page Down and Insert now sends the modified key instead of the plain one, Option+letter on macOS captures the letter instead of the character Option types, and Cmd or Windows-key combinations are no longer captured as a bare letter.
- A subagent's last output in Claude Code, OpenCode and Antigravity steps no longer goes missing from the output pane now and then. When the parent session reported the subagent finished while ctrlyoke was partway through reading the subagent's log, ctrlyoke stopped following it without reading what it had written just before finishing.
- Looking up the Claude Code and Codex model lists no longer raises an uncaught `write after end` or `EPIPE` error in the extension host when the CLI answers after the lookup timed out, or exits before answering.
- `--json` now returns a versioned JSON error for history, export/import, status, secret, license, and dry-run failures. CLI error messages are redacted and consistently prefixed with `Error: `.
- CLI run, step, validate and trust-workflow load failures now use the shared redacting error reporter; validate keeps its existing JSON envelope and multi-line failure report.
- Invalid `--sandbox-mode`, `--permission-mode`, and `--var` values now use Commander argument errors. Run usage failures with `--json` emit the versioned error envelope.
- CLI `--timeout`, `--script-timeout` and `server --port` now reject exponent, hexadecimal, whitespace-padded, blank and unsafe integer values through consistent Commander argument errors.

## [0.5.1] - 2026-11-08

### Changed

- The Feature-Driven Loop template now works like Spec-Driven Loop. It asks for a `testCommand`, which every queued step is told to pass and the review uses as its main gate. It also asks for a harness and model for the orchestrator and for the implementer. The orchestrator writes the plan, queues the work and reviews it, on `opus` by default, in interactive mode so you can watch and steer it. Queued steps run headless on the implementer, on `sonnet` by default. Both default to Claude Code. Before, every step ran on your default harness, model and execution mode.
- The bundled `test-repair` agent is gone. Its instructions are now part of the Fix Tests template's prompt. A workflow you created from Fix Tests earlier still runs, but it logs that the agent was not found and runs without those instructions. Delete its `agent: test-repair` line, or recreate the workflow from the template to get the new prompt.
- The Simple Feature template's last step now commits the changes. Before, it only wrote a commit message.
- The Full Feature Pipeline template now asks for a model next to its review harness, defaulting to `gpt-6.1-sol` on Codex CLI. Before, the review steps ran on that harness's default model.
- The Claude Code and Codex **Model** pickers now list the models the installed CLI reports for your account, with the CLI's own names and order, instead of a list built into ctrlyoke. Claude Code's list adds the older versions your account still offers, such as `claude-opus-4-6`, after the `opus`, `fable`, `sonnet` and `haiku` aliases. Those older versions, and the models Codex hides from its own picker, are listed in the picker's hidden section, the way each CLI's own picker tucks them away; unhide one to keep it in the list. Neither lookup starts a session or uses tokens. Codex models now show Codex's names, such as **GPT-6.1-Sol** instead of **GPT 6.1 Sol**, and Claude's aliases show the model they run, such as **Sonnet 5.5**.
- `sonnet[1m]` and `opus[1m]` are no longer in the Claude Code model list, because Sonnet and Opus now always run with a 1M context. A workflow that still uses one runs `sonnet` or `opus`, as before, but its model field now shows a warning.
- A Claude Code model given as a full ID, such as `claude-opus-4-6` or `claude-fable-5`, is now passed to Claude Code as written. Before, it was replaced by its family's alias, so a step meant for an older version ran the newest one.
- The `ctrlyoke` CLI now passes a Codex model it doesn't recognize to Codex as written, as it already did for Copilot. Before, it silently ran the step on your default Codex model instead.
- Antigravity steps now always get absolute file paths, as OpenCode steps already do, whatever `ui.useAbsolutePathReferences` says. Some agy models resolved a relative path such as `.ctrlyoke/temp/...` against the wrong folder, searched the disk for the file and never read the step's prompt.

### Fixed

- Undo and redo requests for outputs before an imported run's boundary are now
  refused by the extension, even when a client bypasses the dashboard gate.
- Run export now preserves patch paths and binary or non-UTF-8 content, and only
  redacts matching values on added text lines; import previews report patch redactions.
- Exporting a run executed in a managed or named worktree now writes its paths
  as `${workspaceFolder}/…`, so those paths remain portable with the bundle.
- **Reset all to defaults** in Workflow Properties now also resets Max Steps
  and Trusted External Roots to Inherit.

### Changed

- Interactive prompt steps now finish with a distinct **No turn started** status if the harness handles submitted input without beginning an AI turn within 25 seconds. The step does not run retries or end conditions, and the next step starts in a fresh process while resuming the same session.
- Hyphenated and namespaced harness slash-command names are no longer cut short; simple `/command args` prompts are sent verbatim.
- Prompt steps beginning with `!` now show a warning with dashboard actions to convert the command to a script step or remove the prefix.
- A prompt beginning with `!` is now sent to the AI through a prompt file instead of being typed as a harness shell escape.
- Steps in a large folder that isn't a Git repository (such as a Google Drive or OneDrive root) now start straight away. ctrlyoke's before-step file snapshot used to read every file in the folder first, which could take minutes and download online-only cloud files. The snapshot now stops after 20,000 files, 64 MB of content or 5 seconds, and the step then runs without diffs or undo for changes the harness didn't report. Binary files (images, audio, video, archives, office and PDF documents) and files over 512 KB are no longer read for the snapshot, and **Stop** now ends a snapshot that is still running.
- The OpenCode install command shown in the harness picker and the **No CLI coding agent is available** panel now installs OpenCode 2: `curl -fsSL https://opencode.ai/v2/install | bash` on macOS and Linux, `npm install -g @opencode/cli` on Windows. The previous commands only install OpenCode 1.
- OpenCode now receives approved trusted external roots and the other folders of a multi-root workspace, as `external_directory` allow rules, the way the other harnesses receive `--add-dir`. A `custom` step can read and edit there without an approval prompt, which a headless step could never answer.
- A phone or browser that loses control of a terminal by disconnecting gets it back when it reopens the workflow, as long as no one typed in the terminal on the device that took over meanwhile (usually the VS Code panel). Reopening the app no longer means pressing **Take Control** again.
- Declare Codex terminal sandbox support exact; Claude remains partial because its built-in Write and Edit tools can write outside the Bash sandbox (verified on macOS with Claude Code 2.1.317).
- On Windows, Claude Code has no Bash sandbox, so a `sandbox: true` written in a Claude workflow or step now fails before launch, and one inherited from `defaults.sandbox` is skipped with a warning. Claude used to refuse to start, which ended the step with only "Claude reported an error". Codex's Windows sandbox contains writes but does not block network access, whatever `sandbox_workspace_write.network_access` says; the docs now say so.
- **Codex no longer runs in a sandbox by default.** Its sandbox now follows the new `sandbox` property, whose default is Off, instead of the permission mode. Headless and interactive `allowAll` steps that used to run in Codex's `workspace-write` sandbox now run with `-s danger-full-access`. Set `defaults.sandbox: true` (Settings → Workflow Defaults → Permissions → Sandbox) to keep them contained, or `null` (None) to let your `config.toml` decide.
- Codex's approval flag now follows the permission mode alone: `dangerouslyAllowAll` passes `-a never` (instead of `--dangerously-bypass-approvals-and-sandbox`), and `allowAll` and `custom` pass `-a on-request`.
- The `permissions.codexSandboxMode` and `permissions.codexApprovalPolicy` settings are removed. Settings files are migrated to format 2 when read: `codexSandboxMode` becomes the cross-harness `defaults.sandboxMode` (`danger-full-access` becomes `workspace-write`, since "no sandbox" is now `sandbox: false`), and the approval policy is dropped.
- A Codex `custom` step that denies `write` or `shell` no longer switches Codex to its read-only sandbox; the denial is reported as not enforced. Use `sandboxMode: read-only` instead.
- A Codex step with `sandbox: true` now fails at launch if its `additionalArgs` would replace or widen the sandbox: `--dangerously-bypass-approvals-and-sandbox` (or `--yolo`), its own `-s`/`--sandbox`, or a `-c` override of `sandbox_mode`, `sandbox_workspace_write.*` or `sandbox_permissions`. Codex 0.166.0 lets the bypass flag win over `-s`, and the `sandbox_workspace_write` overrides add writable roots or turn on network access, so these steps previously ran less contained than Dry Run reported.
- On narrow screens (under 640 px, such as a phone) the dashboard header keeps the same button groups as the wide layout. The top row holds **New**, Save/Undo/Redo, the run controls and Search/Workspace/Settings. The workflow name and its dropdown take the whole second row, between the **Steps** and **Workflow Properties** pulls. Run, Pause and Stop buttons that can't be used are hidden only when the top row is too narrow for all three: below 425 px in the browser dashboard and 388 px in VS Code (previously 380 px for both).
- Codex steps that run in the `workspace-write` sandbox can now stage and commit: ctrlyoke grants Codex write access to the checkout's Git directory, and to a linked worktree's own Git directory, so `git add` and `git commit` no longer fail with `Operation not permitted`.
- Every error, warning and information message ctrlyoke shows, in VS Code or
  the dashboard, is now also written to the session log in
  `.ctrlyoke/logs/` as a `[Toast]` line. Command errors that have no buttons,
  such as "No file selected", now follow your `notifications.toastLevel`
  setting like ctrlyoke's other messages.
- A workspace `.ctrlyoke/settings.json` whose `defaults.worktree` names a
  `setup` command now needs your approval before that value applies, like
  other workspace settings that run programs. Until you approve it, workflows
  that omit `worktree` use your user value. A value without `setup` still
  applies without asking.
- Continuing a view-only imported run now reports why it cannot continue.
- Run exports now collapse streaming text deltas into sealed attempt output by
  default; `ctrlyoke export --with-stream-deltas` keeps every chunk for replay.
- `ctrlyoke import` can now place exported workspace changes in a managed
  worktree or clean checkout, and explicitly continue the imported run.
- `ctrlyoke import` now prints a workspace-specific preview before writing a
  bundle to history, and includes that preview in its JSON result.
- Imported runs show bundle provenance, and output recorded before import is
  read-only.
- A resume whose session can't be found, or whose ID is badly formatted, now
  warns and starts a new session on every harness. Before, Copilot, Codex,
  OpenCode and Antigravity failed the step, and Claude/Qwen and badly formatted
  IDs started a new session without telling the user.
- **Add Commit to ctrlyoke** has been removed from VS Code's Timeline view
  context menu. Current VS Code versions no longer tell other extensions which
  timeline commit was right-clicked, so the item always failed with "Could not
  resolve a commit hash". Click the commit to open its diff and use **Add
  Commit to ctrlyoke** there, or right-click a commit in the dashboard's
  **History**. The Timeline menu item will return if VS Code makes this
  available again.
- The **Spec-Driven Loop** template now asks for a test command and for a
  harness and model for the orchestrator (the plan and review steps) and for
  the implementer (every step the orchestrator queues). Workflows it creates
  now name these explicitly instead of inheriting your default harness and
  execution mode: the orchestrator runs `opus` on Claude Code in interactive
  mode, and queued steps run `sonnet` on Claude Code headless, unless you pick
  others. Steps are told to pass the test command, which defaults to
  `npm test`. Workflows already created from it are unchanged.
- The **Spec-Driven Loop**, **Feature-Driven Loop**, **Bug Hunt Loop**, and
  **Bug Drain Loop** templates now require their planning, review, and
  bug-hunting steps to leave a clean git working tree. A step with
  uncommitted changes is asked to finish and commit, and the workflow stops
  after two failed retries. Steps the loop queues for itself get the same
  check through the `committed` condition preset, which the orchestrator now
  attaches to every queued step except members of a parallel group, because
  those steps share one working tree. The check previously passed without
  complaint outside a git repository. These loops now also stop before they
  start unless the folder is a git repository with no uncommitted changes, and
  the bug loops re-check that at the start of every pass. Workflows already
  created from them are unchanged.
- **Tested with the latest harness CLIs.** The compatibility docs' "Tested with" row now lists
  Copilot CLI 1.0.107, Claude Code 2.1.319, Codex 0.167.0, OpenCode 2.2.6, Qwen Code 0.26.9 and
  Antigravity 1.5.3.

### Added

- The Codex **Model** picker lists `gpt-6.1-terra`.
- Support OpenCode 2 alongside OpenCode 1 (still from 1.3.16). On OpenCode 2,
  ctrlyoke starts each run with its own private OpenCode server
  (`--standalone`) instead of the shared background service, so the run's
  permissions, MCP servers and completion plugin apply only to it. A resumed
  interactive step passes its prompt on the command line, which OpenCode 2
  honours.
- Interactive OpenCode 2 steps wait for background work. When OpenCode starts
  a background shell command or subagent and ends its turn, the step keeps
  running until each one finishes and OpenCode has replied to its result,
  instead of moving on at the first turn's end. This includes background work
  a subagent starts itself, which OpenCode doesn't report to the main session,
  and the subagent's output, its follow-up turn included, appears under it in
  the step's output.
- Add the workflow `sandbox` property and `defaults.sandbox` setting to control
  terminal write containment independently of tool approval: On (`true`), Off
  (`false`, the default) or None (`null`, pass no sandbox flags so the
  harness's own settings decide). Codex and Claude Code support On; a `true`
  written in a workflow or step fails the step at launch on Copilot CLI,
  Antigravity, Qwen Code or OpenCode, while one inherited from
  `defaults.sandbox` only warns.
- Off turns a harness's own sandbox off: Codex gets `-s danger-full-access`,
  Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox`, and Qwen
  Code `--sandbox=false` with `QWEN_SANDBOX=false`.
- Add the `sandboxMode` property and `defaults.sandboxMode` setting
  (`workspace-write` or `read-only`) to choose how strict On is, with a
  Sandbox mode control in the dashboard.
- Compatibility diagnostics, Dry Run and the Sandbox control flag a sandbox
  request on a harness that can't sandbox, and note a `sandboxMode` that has no
  effect.
- Add `--sandbox`, `--no-sandbox`, `--sandbox-none` and `--sandbox-mode` CLI
  overrides for terminal sandboxing.
- A workspace `defaults.sandbox` or `defaults.sandboxMode` that is less
  contained than your own waits for your approval before it applies.
- The dashboard can export a settled run from its workflow menu, review the
  continuation files before export, and inspect redaction details before sharing.
- Save Workflow and Export Run now share location, name, and browse controls.
- Continuable run exports now include redacted runtime state and a workspace
  patch; `ctrlyoke export --no-changes` omits the patch, and its JSON output
  reports continuation details.
- Run exports now bundle referenced attachments, inline generated prompt bodies,
  validate asset hashes when reading, and warn when an attachment is missing.
- Add `ctrlyoke import` to add a run bundle to workspace history for viewing.
- The dashboard can import a run bundle from the New menu, review its provenance,
  workspace changes, sessions, pending scripts, secret grants and blockers, then
  import it view-only or explicitly continue it.
- Loading a workflow from a run bundle now offers to import the stopped run or
  load only its authored workflow and start over.
- **Add Commit to ctrlyoke** is now in the title bar `...` menu and the tab
  context menu of a commit's diff, the editor that opens when you click a
  commit in the Timeline view or the Source Control Graph.

### Fixed

- **Qwen Code 0.26.9 and later work again.** Qwen 0.26.9 holds hooks in a workspace's `.qwen/settings.json` back until you approve them in its terminal UI, so ctrlyoke's completion hooks never ran: interactive Qwen steps never finished, and workflow `hooks` were skipped in every mode. Each Qwen launch now gets its own copy of Qwen's system settings file with the hooks added, passed with `QWEN_CODE_SYSTEM_SETTINGS_PATH`, and ctrlyoke no longer writes `.qwen/settings.json` or `~/.qwen/trusted_hooks.json`. Hooks of workflows running in parallel in one workspace also no longer run in each other's Qwen processes. A launch removes hooks that an interrupted ctrlyoke 0.4 run left in `.qwen/settings.json`.
- Antigravity 1.5.2 subagents show under their spawn card again. agy 1.5.2 logs each subagent's conversation in the parent's log, and ctrlyoke took that as the step's session: the second spawn card went missing and the subagents' commands showed as the parent's. ctrlyoke also no longer mistakes a UUID in the workspace path for the session ID.
- The first Antigravity step on a machine with no `~/.gemini/config/` folder, such as a fresh Antigravity install, no longer fails with `ENOENT … hooks.json.lock`.
- **Continue** works again on a stopped run, and so does adding a prompt to a
  stopped run with **Run Next**. Both used to do nothing at all.
- **Stop** now kills a running worktree `setup` command, the same way it
  already kills a running pre-condition or script step. Previously the setup
  ran to completion first. The step that never ran stays pending, instead of
  being marked cancelled and skipped on the next **Continue**.
- **Continue**, **Run Next** and **Start** now show the run as running as soon
  as you click, including while a worktree `setup` command runs, so **Stop**
  and **Pause** are available during setup. A continuation used to keep
  showing **Continue** until setup finished. Pausing during setup pauses
  before the first step starts.
- A workflow's own approved `trustedExternalRoots` now reach the harness in a
  real run: `--add-dir` for Claude, Codex, Copilot and Antigravity, and an
  `external_directory` grant for OpenCode. Only a dry run included them before.
  Roots from user or workspace settings were not affected.
- Harness flag completions for OpenCode 2 no longer start a flag's description
  with its value type, as in "string Session ID to continue".
- Undo and redo requests for outputs before an imported run's boundary are now
  refused by the extension, even when a client bypasses the dashboard gate.
- Run export now preserves patch paths and binary or non-UTF-8 content, and only
  redacts matching values on added text lines; import previews report patch redactions.
- Exporting a run executed in a managed or named worktree now writes its paths
  as `${workspaceFolder}/…`, so those paths remain portable with the bundle.
- **Reset all to defaults** in Workflow Properties now also resets Max Steps
  and Trusted External Roots to Inherit.
- Resuming a paused workflow no longer leaves it stuck as running with
  nothing executing when the resume cannot set up, for example when its
  worktree or runner lock cannot be prepared. The workflow now stops with an
  error you can see, and **Resume** tries again.
- A worktree workflow whose trusted external folder is on a drive that is not
  mounted yet, such as a cloud drive that is still connecting, now starts
  instead of failing with `ENOENT ... realpath 'Z:\'`. The folder is still
  passed to the harness, as it already was for workflows that do not use a
  worktree.
- A step's output is no longer lost, and a run's timeline no longer repeats
  event numbers, when something such as antivirus or ctrlyoke's own history
  search indexing briefly holds the run's `manifest.json`. ctrlyoke now waits
  for the file to be released, as it already did for the run's working file.
  If the write still fails, the output that could not be recorded is removed
  cleanly instead of being left half-saved.
- `history show --step final` now reports an unknown state when the run's
  working file is unavailable and the run summary cannot confirm a final step.
- Qwen hooks now keep their native shell on Windows: quoted hooks stay
  unwrapped under Git Bash or PowerShell, and environment-bearing hooks use
  that same shell through the launcher.
- Antigravity shell allow rules no longer match newline-separated commands,
  and a `-settings` flag in workflow `additionalArgs` now disables ctrlyoke's
  permission translation just like `--settings`.
- **Add Commit to ctrlyoke** now warns and inserts nothing when a diff editor's
  commit is unavailable in the workspace repository.
- Hosted workspace viewer Git actions, history and git-ref media now work when
  the workspace root is reached through a symlink or junction.
- Git-ref media now loads deleted files under a symlinked workspace root and
  reads the committed path instead of following a working-tree directory link.
- Numeric `append_step` positions inside a parallel group now relocate after
  the group, even when the requested member has already started. Dashboard
  inserts use the resolved destination for the same execution guard.
- Step claims now notify the executor when they adopt new disk steps, so a
  `parallelWithCurrent` append written during a claim can join the running
  group without waiting for the anchor to finish.
- `read_notes` now tells filtered and cursor-based reads to pass `nextCursor`
  as `since` to continue, and the tool description explains how to page.
- Deleting or restoring runs and trashing a whole lineage now leave it
  untouched when its workflow history descriptor was written by a newer
  ctrlyoke.
- Runner locks and execution leases now stay heartbeated while worktree setup
  runs, preventing a live run from being reclaimed as stale.
- Malformed `$step:` and `$previous:` selectors now show a prompt diagnostic
  even when they do not use `:summary`. Unknown `$` tokens and prose after
  `$previous:` remain unaffected.
- `~diff` is now labelled as unstaged changes in completions, the empty-state
  message, and the prompt editor guide. The message points to `~staged` for
  staged changes.
- History show now reports a skipped final step as skipped, matching history
  steps. Negative history `--offset` and `--limit` values now explain the
  minimum allowed value.
- Typing after `~` in the dashboard prompt editor lists matching commits
  newest first. They were sorted by the length of their subject, so the most
  recent match could sit below older ones, out of view. Commits whose message
  body (not just the subject) contains the text you type are now listed too.
- Antigravity shell permission rules keep colons that are part of the
  command. Only a trailing `:*` marks a prefix, so `shell(npm run test:unit)`
  now allows or denies exactly that command instead of `npm run test`, and a
  denied `shell(C:\tools\deploy.exe:*)` no longer blocks every command that
  mentions `C`. A denied prefix that ends in a symbol, such as
  `shell(rm -rf /:*)`, now also blocks longer commands like `rm -rf /home`.
- Headless OpenCode steps no longer reach the model wrapped in extra quotes.
  `opencode run` quoted any prompt containing a space and escaped its inner
  `"`, so a file reference under a folder with a space in its name arrived as
  `\"C:\Users\Jane Doe\…\"`. ctrlyoke now sends the prompt on stdin, which
  OpenCode passes through unchanged. Dry-run previews note that the prompt is
  piped on stdin rather than shown in the command.
- The workspace viewer previews images, video, audio and PDFs inside
  dot-folders such as `.github/`, and in any workspace that itself sits
  under a dot-folder. These working-tree files used to fail with "This image
  can't be displayed".
- Codex subagent output is no longer lost when a later step or workflow
  spawns a subagent with a task name used earlier, such as `worker`. Its
  output, token usage and completed spawn card used to appear only for the
  first session to use that name until VS Code was reloaded.
- MCP `append_step` with `position: "parallelWithCurrent"` from a step that
  is not already in a parallel group now starts the new steps right away,
  beside the step that added them. They used to wait until that step
  finished, even though the response reported `promoted: true`, so an agent
  waiting on its parallel helper hung until the step timed out. Every step
  in a multi-step append now starts this way.
- `ctrlyoke history show --step final`, `final:latest` and `final:N` on a run
  whose final step never ran now report "the final step has not run
  (pending)", as a JSON notice with `--json`, instead of printing nothing or
  failing with "valid final pass numbers are 1 to 0". An invalid final
  selector such as `final:0` no longer lists the queue-index range in its
  error.
- Editing, removing or moving a step that has already run now fails with
  "Cannot remove a step that has already run". The old message, "a completed
  step while the workflow is running", was shown for settled runs and failed
  steps too.
- The "Rendering output…" overlay no longer flashes over the output pane each
  time a live run streams a new event. It now appears only when output has
  taken more than half a second to render.

## [0.4.0] - 2026-10-31

### Added

- The workspace viewer plays video and audio files and displays PDFs, including
  in Before/After diffs. PDFs have an **Open in new tab** link, and files with
  codecs the browser can't play offer open and download links.
- The prompt editor's spell check can learn your words. A flagged word's quick
  fixes now include **Add "word" to dictionary** and, with a workspace open,
  **Add "word" to workspace dictionary**, even when there are no spelling
  suggestions. The words are saved to the new `spelling.words` setting, which
  starts out containing `ctrlyoke`; user and workspace lists are combined.
  **Settings → General → Spelling** lists the words for editing and has a new
  `spelling.enabled` switch that turns spell check off.
- **File History** in the workspace viewer has an **Expand all diffs** /
  **Collapse all diffs** button. After you expand all, commits that load as you
  scroll arrive expanded too.
- **Waiting for input** notifications are on by default and fire once when a
  harness is blocked on a permission prompt or question. They work on every
  harness except Antigravity.
- **Screen reader support in the dashboard.** A screen reader now hears when
  a step starts, finishes or fails, when the AI asks a question or is waiting
  for input, and each response once it finishes, read as a summary of what the
  step did and the AI's last message. **Settings → General → Accessibility**
  can also read responses as they stream, or turn announcements off.
  `Alt+L` reads the last response again. In the output pane every step header
  is a heading and every AI message an article, so heading and article
  navigation jump between steps and messages. **Terminal screen reader mode**
  makes the Terminal tab readable. See
  [Screen readers and dictation](https://ctrlyoke.dev/docs/guide/accessibility).
- **Exit Terminal and Exit All Idle Terminals** in the workflow list's right-click menu. They send the harness Ctrl+C so its TUI quits, then end the process. Running and paused workflows are left alone, and the session stays resumable.

### Changed

- A **Subagent:** card's prompt and response now start collapsed, behind
  **Show prompt** and **Show response**, since the agent's own rows below the
  card already show its work. Find opens either section when a match is inside
  it, and a section stays open or closed when it scrolls out of view and back.
- Workspace viewer images now load through the raw media route instead of JSON.
  Images over 2 MB now open and diff. The 2 MB limit applies to text files only;
  workspace images up to 512 MB open, and Git diff images up to 50 MB can be
  compared.
- A running final step now gets the same pulsing outline as a running queue
  step, in both the steps panel (around the whole footer, expanded details
  included) and the collapsed chip rail.
- Antigravity CLI 1.4.10 is now the minimum supported version because it adds
  `--settings`, which ctrlyoke uses to deliver per-run permission rules.
- Antigravity now enforces supported `allowedTools` and `deniedTools` patterns.
  `allowAll` auto-approves tools while honoring the deny list.
- Antigravity's `custom` permission mode no longer adds `--sandbox`, so it
  means the same as on the other harnesses. Under agy's sandbox, even an
  allowed command could not write the workspace on Windows. Add `--sandbox` to
  the workflow's `additionalArgs` to keep the old containment.

- In the Agent & Skills Manager, the **skills.sh** toggle under **Discover &
  import** is now a **Browse skills.sh** button. Once clicked, it fades out and
  the browser fades in, and the browser stays open until the window reloads, so the skills list and the
  browser beside it line up at the top. **Check for updates** moved up beside
  the **Discover & import** heading.

- The settings drawer's tab rail no longer shows a scrollbar when it is too
  short for every tab, so the scrollbar no longer squeezes the tab icons.
  A fade with a chevron at the top or bottom shows that more tabs are out of
  view; click it to scroll. Selecting a tab that is out of view scrolls it
  into view.

- The prompt editor loads its spelling dictionary once and shares it between
  editors, instead of loading it again for each one. Misspellings are now
  underlined as soon as the dictionary loads rather than after your first edit,
  and words with accented letters such as "café" are checked whole instead of
  being split at the accent.

- The find bar in the prompt editor and the workspace file editor (`Ctrl+F`)
  now matches the output pane's: it sits in a strip above the text, so it
  never covers the first line, shows the match count, and has icon toggles
  for match case, whole word and regular expressions. The replace row is
  collapsed behind a chevron until you open it. In a narrow editor the
  buttons wrap onto a second line instead of squeezing the search box. A pressed match-case toggle in the output pane's find bar is
  now shaded the way VS Code shows it.

- **Commit**, **Push** and **Pull** in the dashboard's Source Control pane no
  longer give up after 5 minutes. They now wait however long your Git hooks
  take, so a pre-push hook that runs a long test suite no longer fails with
  "timed out after 300 seconds".
- The **Dry Run** button is gone from the dashboard header. Open a whole-workflow
  Dry Run from the workflow menu instead (right-click the workflow name in the
  header, or the displayed workflow's row in the list), or by right-clicking
  the first run button as before.

- When one step fills the output pane, its header and the start of its prompt
  or command stay at the top below the run banner while you scroll through its
  output. A parallel group keeps its group header there instead. A pin on every
  step header turns this on or off for all steps. The steps panel and its
  collapsed chip rail also mark the steps whose output is currently on screen,
  including the final step and which of its passes you are reading.

- A disabled final step's row in the steps panel no longer says "disabled";
  its status icon and toggle show it, and its tooltip names it. The row no
  longer overflows the panel and gives it a horizontal scrollbar.

- The run summary banner at the top of the output pane is no longer pinned by
  default, so on a phone the banner and the pinned step header don't fill the
  pane. Dashboards that already saved a layout keep their setting. A step
  header's harness and model stay on one line; a long model name is shortened,
  with the full name in its tooltip.

- A step header is at most three lines tall; in a narrow pane the harness and
  model, now shown last, are what gets cut off. A narrow pane also drops the
  header's timestamp, shortens its change link to "View N" and pins one line
  of the prompt instead of two. Hovering a step header always shows its start
  time, step, retry or re-run, harness, model and changed files. The
  pinned header now casts a shadow over the output instead of fading out the
  prompt's last line, and the prompt sits closer to its header.

- The dashboard stays responsive on large running workflows. Opening one no
  longer rebuilds the output pane once per completed step, bursts of updates
  are applied together, and a running step's output no longer slows every
  update down as it grows.
- Pause shows the pausing state as soon as you click it, so a busy dashboard
  no longer makes the click look ignored.
- Stop takes effect right away even while the extension is busy with another
  dashboard request. It still waits behind a Run or Resume of the same run
  that was sent first.
- Each rebuild of a large run's output pane and minimap reuses the undo
  details of finished steps instead of recomputing them, and opening run
  history no longer runs `git` to find the repository on every load.
- `.ctrlyoke/.gitignore` now also ignores `coordination/` and
  `execution-leases/`. ctrlyoke keeps these there only in a folder that is not
  a Git repository, so running `git init` later no longer shows them as
  untracked files. An existing generated `.ctrlyoke/.gitignore` gains the two
  entries the next time ctrlyoke opens the workspace.
- A finished workflow no longer keeps refreshing its runner lock in the
  background. Workflows that were paused and resumed, or ran in a named
  worktree, used to leave these refreshes running after they completed, which
  added file-system load and logged `updateHeartbeat: failed` warnings naming
  workflows that were no longer running.
- Editor `@` completions resume budgeted scans across narrowed file results, so later files can appear as a query is extended.
- Workspace viewer file history continues one snapshot-owned Git walk across
  opaque server-side cursors, pages densely across trusted-root filtering without
  dropping merged-branch commits or re-walking earlier history, and returns
  partial pages at the deadline so slow first pages can still load and continue.
- Workspace viewer file history continues through consecutive short pages while
  the loaded rows remain inside the current viewport range.
- VS Code workflow pickers now show Git-ignored workflow files when
  `hideGitIgnoredFiles` is disabled.
- Git-backed file listings now skip broken nested repositories and fall back to
  filesystem walks when Git is unavailable or refuses the repository.
- Editor paste and output-capture placeholders are removed after five minutes if no
  reply arrives; late successful replies insert their references only when that
  timeout removed the placeholder. Preview reply resolvers expire after five minutes.
- Pending editor attachment placeholders now survive prompt switches, bulk mode,
  and step reordering when the step has a stable runtime identity; identical
  placeholders reattach in document order, and detached replies or timeouts are
  applied when their prompt returns.
- Dashboard history searches use the available index while another process rebuilds; complete CLI searches can wait for a live rebuild.
- Dashboard history searches now rebuild missing or stale indexes in the background and show the active query's results when the rebuild finishes.
- Dashboard history searches join one active rebuild, cancel superseded follow-ups, and report rebuild failures.
- Workspace viewer diff downloads stream Git output without a size cap and
  report failures to the user, including the working tree's untracked file list.
- Workspace viewer working-tree diff downloads keep streaming when Git cannot
  list untracked paths, and include those paths when root scoping uses only
  exclusions.
- Workspace viewer worktree diffs page from frozen branch snapshots and show
  retryable errors when a page fails to load.
- Workspace viewer commit and file history now page from frozen Git tip hashes,
  keeping snapshots small and each Git history request bounded to one page.
- Skills registry resolution ranks slug matches across folder paths and probes
  candidates with bounded concurrency, reporting when its safety bound applies.
- Skills registry resolution and update checks resume bounded walks of truncated
  repository trees, stop when the requested skill is found, and keep unmatched
  lookups within one walk budget. Later lookups skip candidates whose name did
  not match, so a retry searches further. They verify skill-folder completeness before installing files or
  comparing updates, and root-level skills fail loudly when a truncated
  repository walk cannot confirm their full folder tree.
- Run bundle loading streams `events.jsonl` and limits individual event lines,
  so exported bundles can exceed the small JSON file size cap.
- Dashboard completion requests from separate sources no longer cancel each
  other, and hosted run-view reconnects reload on the new connection so later
  output and replay continue reaching it.
- Copilot model discovery retries in the background up to two times after a
  subprocess timeout, while its fallback models remain available for validation.
- Timed-out statusline commands keep any output already produced, and failures
  to spawn Windows `taskkill` remain non-fatal.
- Subprocess timeouts are recognized consistently across interpreter probes,
  Git operations, and CLI model discovery; Codex probes do not spawn after the
  launcher resolution outlives their timeout.
- **The Worktrees settings tab says when an open terminal is the only thing holding a worktree.** A named worktree stays reserved while its finished workflow's harness terminal is open, which blocks Sync. Its row now reads **Held by open terminal** and offers **Exit terminal**. **Exit holding terminals** exits all of them so that **Sync All** includes those worktrees.
- **Tested with the latest harness CLIs.** The compatibility docs' "Tested with" row now lists
  Copilot CLI 1.0.105, Claude Code 2.1.316, Codex 0.166.0, OpenCode 1.19.5 and Qwen Code 0.26.4
  (Antigravity stays at 1.4.12).

### Fixed

- On Windows, Qwen Code workflow hooks whose command contains double quotes,
  such as a script path with spaces (`node "C:/my scripts/hook.js"`), now run.
  Qwen passes hook commands to `cmd.exe` in a way that breaks quoting, so these
  hooks silently never ran unless Qwen was started from Git Bash; ctrlyoke now
  launches them itself.
- What subagents do now appears under their spawn card in headless runs of
  Codex CLI, OpenCode and Antigravity CLI, as 0.3.0 intended. Codex 0.166's
  larger session headers, OpenCode's headless `task` events and Antigravity
  1.4.12's one-subagent-per-call `invoke_subagent` each kept a subagent's
  commands, text and token usage out of the step's output.
- When Codex CLI ran subagents in parallel, one subagent's command or reasoning
  could appear under another's spawn card, or be missing, and the main agent's
  output could be dropped while a subagent started.
- OpenCode is given absolute paths to the prompt and other files ctrlyoke
  references, as it is in a multi-root workspace. With relative paths, its
  models often searched other folders for the prompt file and stopped when
  headless permissions denied the search.
- On Windows, ctrlyoke starts OpenCode 1.19's `opencode.exe` directly instead
  of through its `opencode.cmd` shim.
- Dotted Antigravity MCP server ids now work; ctrlyoke rewrites unsupported
  characters in server ids to underscores and uses the rewritten id in rules.

- In a workspace folder that is not a Git repository, a file added after the workspace opens now
  appears in `@` completions straight away. It used to stay missing until the file list was
  rebuilt, for example by toggling `ui.respectGitignoreForCompletions`.
- Commit message generation with opencode can submit its message again. `mcp__<server>__<tool>`
  entries in `allowedTools` and `deniedTools` are now translated to opencode's `<server>_<tool>`
  tool names, so opencode no longer rejects tools a workflow allows.
- Commit message generation no longer shows the "Headless mode with limited tool permissions"
  warning; its narrow permissions are intentional.
- Managed language-server disposal stops servers before awaiting in-flight starts,
  and an unanswered initialize request now times out after 60 seconds and is reported as a crash.
- Scrolling up a little from the bottom of a finished run's output no longer snaps back to the
  bottom. The output pane still needs a longer scroll to stop following a running workflow.
- When a failed pre-condition continues into its step, the output pane shows the pre-condition's
  verdict row and the step's header, prompt and command rows again.
- When several VS Code windows open at once, ctrlyoke now loads in all of them. A window could fail
  to activate with "Timed out waiting for lock: …\projects\.registry.lock" when another window took
  more than 5 seconds to register its project; it now waits for as long as that window is alive.
  The CLI, the MCP server and `ctrlyoke history prune`/`relink` wait the same way.

## [0.3.0] - 2026-10-24

### Added

- **`workflow_status` reports per-step git outcomes.** Finished prompt steps show HEAD at start and end for captured repositories, plus whether the workspace was dirty when the step ended.

- **MCP `append_step` accepts agent and skills overrides and reports effective settings.** The append result shows the resolved harness, model, execution mode, session behavior, and condition preset names for every added step, including parallel members.

- **Condition presets for MCP-queued steps.** Workflows can define named,
  author-controlled condition scripts that MCP agents attach to steps by name.

- **MCP `append_step` and `edit_step` can set `executionMode`.** Their results warn when a step resolves to Codex in interactive mode, since Codex cannot wait on background work in either mode.

- **Subagent calls have dedicated output cards** labelled **Subagent:**, showing agent details, live progress, the prompt the agent was given, and the final result. Rows from a subagent's own activity carry the same **Subagent:** label.

- **The `workflow_status` MCP tool reports execution mode.** Its metadata gives the workflow's
  `executionMode`, and each prompt step lists the `harness` and `executionMode` it ran with (or will
  run with). The built-in workflow orchestrator and workflow composer agents use this to tell
  queued steps how to wait for long commands. A headless step can't wait on background work,
  because its process exits when the agent ends its turn. codex-cli can't in either mode.

- **Install skills from skills.sh in the Agent & Skills Manager.** The Skills list has a
  **skills.sh** tab that searches the public skills.sh directory, sorted by install count, with
  each skill's security audit verdict. Before you search it lists the top skills on skills.sh, from
  a snapshot bundled with the release, and the results can be filtered by install count or to
  skills that passed every audit. On wide windows it sits beside the skills list. **Import** shows the audits and the skill's `SKILL.md` on
  GitHub, then installs that commit into your workspace or user ctrlyoke skills folder. A skill
  with audit warnings or no audit needs an extra confirmation. **Check for updates** compares
  installed skills with their GitHub repositories, and **Update** reviews and installs the newer
  version, asking first before it replaces files you edited.

### Changed

- **Re-run asks before starting a new run, except for favorites.** Re-run
  replays a workflow from its first step and sits beside the workflow picker,
  so a stray tap could restart a long conversation-style workflow. It now shows
  a confirmation for every workflow that isn't a favorite. The new
  `ui.confirmRerunOperations` setting chooses **Always**, **Except favorites**
  (the default) or **Never**. The dialog lists all three with the current
  choice selected, and picking another one saves it.

- **On narrow screens the header keeps every run button that works.** A
  stopped run with steps left to execute showed only **Re-run** below 380px
  wide, hiding **Resume**. Narrow layouts now hide only the buttons that would
  be disabled at full width.

- **Workflow file discovery uses Git candidates in checkouts and an asynchronous walk elsewhere.** Ignored workflow files are loaded on demand when the hosted picker is configured to show them.

- **Workspace search and `@` completions include files inside nested Git repositories and initialized submodules.** Directory entries are excluded from search file results and the completion index.

- **Large Git file listings use the long Git timeout.** Git listing failures are no longer mistaken for non-repositories; recovery paths log when they use a degraded filesystem walk, and the hosted workspace explorer marks children of wholly ignored directories as ignored.
- **Editor `@` completions resume budgeted scans across keystrokes.** Extending a query continues from the last scanned index position, so files later in large workspaces can appear without sacrificing fuzzy ranking.
- **Run-view loads no longer retry or roll back because of slow responses.** The panel waits for its reliable message transport; hosted clients retry after reconnect, duplicate requests join in-flight work, and a late snapshot can still complete the latest navigation.
- **Editor file operations stay responsive and complete after slow replies.** Prompt conversion, pasted images, output snapshots and image preview lookups bypass the shared route queue; client deadlines report that work is still pending, and late replies are applied or surfaced without caching preview timeouts.
- **Dashboard completion requests no longer block other clients and are superseded immediately by newer keystrokes.** Slow workspace symbol lookups and file-index polling stop emitting results after cancellation.
- **Statusline forwarding preserves the last good custom output when a command times out.** The wrapper allows 1.5 seconds, skips unused forwarding in ctrlyoke-style mode, and kills Windows command process trees on timeout.
- **Python and PowerShell interpreter probes no longer block the extension host.** Timed-out or failed probes fall back for one script and retry on the next resolution.
- **Codex quota refresh works with Windows npm installs.** The app-server probe now resolves the Codex launcher before spawning it.
- **`ctrlyoke commit` handles large commits.** Git add and commit output no longer hits Node's default 1 MiB buffer limit.

- **Copilot and OpenCode model discovery handles slow and large CLI output.** Discovery waits up to the shared 30-second CLI check limit, retries Copilot in the background after a timeout, and no longer accepts truncated OpenCode output as a complete model list.

- **Failed push, pull and commit in the workspace viewer show git's own
  error.** When a push is rejected, a pull would overwrite local changes, or a
  pre-commit or pre-push hook fails, the Source Control tab shows what git and
  the hook printed instead of `HTTP 500: Internal server error`. Long hook
  output scrolls in place and opens at its end, where the verdict is. The same
  applies to staging, unstaging and discarding a file. A commit, push or pull
  whose hook prints more than 1 MB of output no longer fails because of it.
- **A claude-cli step that starts a Claude Code workflow waits for the
  workflow.** A step whose agent launched a `Workflow` and then ended its turn
  used to complete right away while the workflow's agents were still running.
  It now waits, like it does for other background work, until the workflow
  reports back and Claude's follow-up turn ends. The workflow shows as a
  subagent card listing each of its agents and the current phase. Each agent's
  activity streams into the output under that card, and its tokens count
  toward the step's usage.

- **Subagents still running when an interactive step completes keep streaming.**
  Their later activity now appears as follow-up output instead of stopping at
  the step's completion.

- **claude-cli notices are labelled System message, not User message.** Notes
  that Claude Code adds to the conversation itself, such as the image-resize
  note after a screenshot is read, appear in the output as **System message**
  (in the dashboard, the CLI and Markdown exports) and as `<systemMessage>` in
  `$previous` context. Messages you type into the terminal are still labelled
  **User message**.

- **Workspace search loads results as you scroll and shows a result count.**
  The workspace viewer's Search tab no longer has a **Load more** button: the
  next results load when you scroll near the end of the list. A count above the
  results reads like **150+ results** while the search is still looking and
  becomes exact once every file has been read. A search stops after 10,000
  results.

- **Workspace search finds git-ignored files again.** With **Include git-ignored
  files** on, a workspace with a large ignored folder such as `node_modules/`
  returned no results at all, because listing every ignored file used up the
  search's time limit before any file was searched. It also briefly froze the
  extension host. Ignored folders are now searched after your other files, and
  only as far as the results you scroll to need.

- **A step's file changes are no longer lost in a workspace with many changed
  files.** Once a workspace had roughly 15,000 or more uncommitted or untracked
  files, for example a virtual environment or dependency folder created before
  it was git-ignored, `git status` produced more output than ctrlyoke accepted.
  Every step then recorded no file changes and offered nothing to undo. The
  limit is now 50 MB. If `git status` still fails when a step starts, files that
  were already changed are no longer reported as the step's changes, so undo
  cannot revert your own work.

- **Source Control shows an error when git status fails, not a clean tree.** In
  the workspace viewer, a large checkout whose `git status` timed out after 10
  seconds or produced too much output showed **no changes**. Status now gets
  the same limits as other long Git operations, and a failure shows its error.
  Discarding a file and opening its diff also fail with that error instead of
  guessing the file's state.

- **The workspace viewer reopens where you left it.** Closing and reopening it
  keeps the Search tab's query and results, and the commit, ref or file-history
  diff shown in Source Control, instead of clearing them.

- **Web searches show what they found, on every harness.** A web search row now
  shows the query as its heading, with the answer and sources in the same
  collapsible output as other tool calls. Searches from Claude and OpenCode
  previously appeared as generic tool calls, Copilot's appeared as an MCP call
  to `github-mcp-server`, and Codex's did not appear at all; all of them now
  show as web searches. Codex's page opens and in-page searches are shown too.
  Search results are also included in prior-step context, run history search,
  and markdown export.

- **Parallel web searches keep their own results.** When two web searches ran at once, for
  example in two subagents, one search's result or error could show on the other's row while
  that row stayed pending. Each search is now paired with its result by its tool call ID.

- **Copilot steps finish when the workspace is a subdirectory of a repository.** Copilot loads
  hooks only from the repository root's `.github/hooks/`, but ctrlyoke wrote its hook files under
  the workspace folder, so Copilot never reported a step's start or end. Hook files now go in the
  repository root's `.github/hooks/`, and your own workflow hooks still run in the workspace folder.

- **Faster startup on Windows.** Reading stored secrets and license details no longer starts a
  new PowerShell process for every value. One helper process serves them all, so VS Code no
  longer pauses for several seconds while ctrlyoke starts, and saving or removing a secret takes
  a fraction of a second.

- **Workspace tool permissions wider than yours need approval.** A `defaults.toolPermissions`
  value in a workspace's `.ctrlyoke/settings.json` that grants more than your user setting (for
  example `dangerouslyAllowAll`, a removed denied tool, or `none`) now waits for the same
  one-time approval as workspace hooks and default scripts, through the dashboard prompt or
  `ctrlyoke trust-workspace-settings`. Until you approve it, your user value applies, and a
  noninteractive `ctrlyoke run` exits with code `2`. A workspace value that only narrows your
  permissions still applies without asking.

- **Run definitions changed outside ctrlyoke are refused.** ctrlyoke now keeps a record of every
  run definition it writes, under `~/.ctrlyoke/projects/` in both storage modes, so an agent that
  edits a run file in `<workspace>/.ctrlyoke/.runs/` can no longer change a pending step's
  scripts, end conditions or tool permissions. A running workflow ignores such a change, puts back
  the definition ctrlyoke last wrote and shows a warning on the current step. Any other run
  becomes read-only, with a **Definition changed outside ctrlyoke** banner, until you choose
  **Restore** or **Accept change** (or run `ctrlyoke step restore-definition` /
  `ctrlyoke step accept-definition`). Hand-editing a run file now needs the same review. In
  `workspace` mode, a run ctrlyoke has no record of writing, such as one created outside it or
  pulled from another machine, is read-only until you accept it. Runs already in your history
  when you upgrade are trusted.

- **Headless steps warn when they end with background work still running.** The warning appears as a ctrlyoke notice rather than in the reply; headless prompts also tell agents to wait for long commands in the foreground.
- **Antigravity cost estimates now include separately reported thinking tokens.**
- **Cost tooltips flag upper-bound estimates.** When a model has no known cache-read price, its cache reads are still priced at the full input rate, but the tooltip now says the figure is an upper bound and how to get an exact one with a pricing override.
- **Sonnet 5.5 cache reads use the corrected $0.20/M rate.** The sync script
  checks the upstream value so the temporary correction can be removed when
  models.dev is updated.
- **Step cost estimates include parent agent tokens and price subagents at their own model.**

- **MCP `edit_step` no longer lets agents set or clear harness arguments.** The deprecated
  `additionalArgs` input remains accepted by the schema for compatibility, but calls using it
  fail without applying any edits. Workflow authors retain control of harness command flags.
- **Nested Claude subagent spawn cards now receive their progress and completion updates.**
  Updates emitted while a subagent starts another subagent stay attributed to the nested card,
  so it completes in place instead of leaving a running card and adding a duplicate row.
- **Step token totals and cost estimates include foreground subagents.** Subagent work was
  missing from every harness except Copilot; in measured Claude Code interactive sessions it was
  about 40% of the cost. Claude Code headless uses its per-model result totals, Qwen Code
  headless its process-wide usage (which also counts background memory calls), and the other
  harnesses follow each subagent's own log. Each model is priced at its own rates, so a subagent
  on a cheaper model is no longer billed at the parent's. If a subagent's log can't be read, the
  token count is shown as a lower bound and no cost estimate is given. Earlier runs keep their
  recorded totals.
- **Subagent activity is attributed to its spawn in headless and interactive output.**
  Child commands, text and thinking are indented and labelled under their spawn card, so parallel
  and nested subagents stay distinct. The `history show --json --events` payload replaces the
  always-`direct` `callerType` field with optional subagent attribution and spawn metadata;
  existing run histories with `callerType` remain readable.
  Background subagents (Claude Code launches parallel `Agent` calls this way by default, and Qwen
  Code and Copilot CLI have background modes too) are attributed the same way as foreground ones.
- **A Copilot step that reads its background shells until they finish now completes when its turn
  ends.** When Copilot waited on a background shell with `read_powershell` and the shell finished
  during that wait, ctrlyoke kept treating the shell as running. The step stayed running for 10
  minutes after Copilot was done, until the idle timeout completed it.
- **An interactive Qwen Code step waits for its background work.** When Qwen Code started
  background shells, monitors or subagents and ended its turn, the step completed straight away,
  before the work finished or Qwen Code dealt with its result. Each task's completion
  notification was also shown as a message you had typed. The step now keeps running until the
  last task's follow-up turn ends, like Claude Code, Copilot and Antigravity steps.
- **The "CLI is older than this extension" notice only names a CLI installed with npm.** After an
  extension update, it could name the CLI copy bundled in the previous extension version's folder,
  which runs whenever you or an agent type `ctrlyoke` in a VS Code terminal, even if you never
  installed the npm CLI.
- **The MCP Manager and the Stats tab name where their data comes from.** The MCP Manager's
  "Registry" tab is now **MCP Registry** and says it searches `registry.modelcontextprotocol.io`.
  The Stats tab says cost estimates use list prices from models.dev, bundled with each release.
- **A step you stop stays stopped, and Continue runs the next step.** If the harness reported the
  stopped step finished after you pressed Stop, the step turned completed and the following step
  was marked stopped without running, so Continue skipped it.
- **Token totals for Claude Code, Copilot, OpenCode and Antigravity now include cache writes.**
  Cache-created tokens are input the model processed for the first time, but these harnesses
  report them separately from input, and the attempt total left them out. A Claude Code step's
  total could be many times lower than a Codex step doing the same work. The step tooltip, the
  CLI and the Stats tab now count them. Totals already recorded for earlier runs are unchanged.
  [Reading a step's token counts](https://ctrlyoke.dev/docs/guide/usage-and-stats#token-counts)
  explains how each harness reports tokens.
- **Claude Code cost estimates price 1-hour cache writes correctly.** Claude Code writes its prompt
  cache with a 1-hour lifetime, which Anthropic bills at twice the input rate, but ctrlyoke priced
  every cache write at the cheaper 5-minute rate. Estimates for Claude Code steps were up to about a
  quarter too low and now match the cost Claude Code reports itself. Costs already recorded for earlier runs
  are unchanged.
- **A model pricing override now applies even when the harness reports its own cost.** OpenCode
  steps, and Claude Code steps run headless, used the harness's figure and ignored your
  override.
- **Security updates for bundled dependencies.** body-parser 2.4.0 fixes a denial of service
  in the hosted dashboard server caused by trailing bytes after a compressed request body
  ([GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828)), and fast-uri 3.1.9
  fixes four URI parsing flaws in schema validation.

## [0.2.1] - 2026-10-22

### Changed

- **Settings → Worktrees shows each worktree's Git status.** Every row starts with a posh-git
  style line such as `[feature/x ↑18 +1 ~0 -0 | +0 ~3 -0 !]`: commits ahead of and behind your
  checkout's branch, then staged and unstaged changes. A label beside it says whether the branch
  is ready to merge, has uncommitted changes or conflicts, or is behind. Branch names use the
  commit graph's colors.
- **ctrlyoke tool calls in the output pane name the tool that was called.** Rows for ctrlyoke's
  own MCP tools showed only a result summary such as "Step 7/7 · running · Codex"; the header now
  starts with the tool name (`workflow_status · Step 7/7 · running · Codex`), find-in-output
  matches it, and hovering it shows the full `MCP: <server>.<tool>` label.
- **Ctrl/Cmd+C copies selected output text again in the VS Code panel.** Since VS Code 1.143,
  the copy shortcut moved focus back to the last focused control (such as the prompt editor)
  before copying, so the output selection was lost and nothing was copied.
- **"Hide full output" stays at the top of the output pane while you scroll an expanded result.**
  It now sticks below the pinned run banner, so a long output can be collapsed from anywhere
  inside it. Before, it scrolled away with the output, and with the run banner pinned it was
  drawn over the output's first lines.
- **OpenCode permission request hooks now run when a tool needs approval.** OpenCode delivers the
  request through its plugin event handler; the compatibility matrix now reflects that the event
  is available but allow/deny decisions are not supported.
- **OpenCode enforces per-server MCP tool denials.** Denied tool names now match OpenCode's
  sanitized `<server>_<tool>` names, including server IDs with punctuation.
- **Qwen remote MCP servers use their configured transport.** Streamable HTTP servers now use
  Qwen's `httpUrl` field, while SSE servers continue to use `url`.
- **Qwen MCP servers receive resolved managed secrets.** Secret values are substituted into the
  per-process inline MCP config, and the config is redacted from displayed command lines.
- **Qwen API errors now fail the step.** Qwen stream-json can exit with code 0 after an API
  rejection; ctrlyoke now reports its in-band error instead of completing the step successfully.
- **Codex approval settings remain compatible with current CLI releases.** The deprecated
  `untrusted` setting maps to `on-request` for Codex 0.149.0 and newer while retaining its
  original behavior on older supported releases.
- **Codex starts in read-only sandboxes.** It no longer receives `--add-dir` for the workspace
  itself or for external roots when the effective sandbox is read-only.
- **`general.autoLoadRecentSession` (now labelled "Reopen last workflow on startup") works
  when turned off.** Off now starts every new window on a new workflow. Before, the dashboard
  reopened the workflow it was last showing regardless, and the setting only mattered when there
  was nothing to reopen. A hosted browser without a workflow in its URL now shows the panel's
  workflow instead of the most recently modified one while the setting is off. On (the default)
  behaves as before: the last viewed workflow, otherwise the most recently modified one.
- **Harness CLI version policy.** A CLI below its minimum supported version is no longer refused:
  ctrlyoke launches it, warns when a workflow that uses it starts, and repeats the update command
  if a step fails. A CLI at or above the minimum never warns, even when a newer release exists, so
  opening a new ctrlyoke no longer flags every harness you haven't just updated. The compatibility
  docs' "Recommended" row is now "Tested with" and is informational.
- **Raised minimum CLI versions.** The minimum is now the oldest release with every CLI feature
  ctrlyoke uses: Codex 0.129.0 (older releases reject `--enable hooks`, so every step fails to
  start), Qwen Code 0.15.5 (older releases reject `--mcp-config`, so steps with MCP servers fail),
  and Antigravity 1.2.6 (older releases cut headless steps off after 5 minutes). Per-feature
  verified versions now start at each harness's minimum, so supported CLIs no longer get
  "unverified" warnings.
- **Every harness now counts as image-capable.** Image references (`@path` to a `.png`, `.jpg`,
  `.gif` or `.webp`) reach Qwen Code, Antigravity and interactive OpenCode natively, so the
  compatibility matrix and the prompt editor no longer warn that images are unsupported or only
  partly supported for them. The docs' verified-versions table now labels this row **Images**.
- **Tested with the latest harness CLIs.** The compatibility docs' "Tested with" row now lists
  Copilot CLI 1.0.103, Codex 0.163.0, OpenCode 1.19.4, Qwen Code 0.26.0 and Antigravity 1.4.5
  (Claude Code stays at 2.1.308). Minimum versions are unchanged.

### Fixed

- **Codex MCP calls appear in the run timeline.** Codex rollout logs now report MCP
  calls as completed `McpToolCall` items in `event_msg`; ctrlyoke records those rows
  while continuing to read the earlier response-item representation.
- **Claude Code asks before unlisted tools in interactive `custom` mode.** ctrlyoke now starts
  Claude with `--permission-mode default`. Before, it passed no mode, so a `defaultMode` such as
  `bypassPermissions` in your own Claude settings ran every tool without asking and the allow list
  had no effect.
- **Antigravity `preToolUse` and `postToolUse` hooks run.** ctrlyoke wrote them in a form agy
  ignores for tool events, so they never fired. They now fire on every tool call.
- **Codex errors are shown instead of an exit code.** When Codex rejects a request (for example a
  model that doesn't exist or that your account can't use), the step now fails with Codex's own
  message instead of "Process exited with code 1".
- **Pro license activation on macOS.** Activating a license no longer fails with "could not save
  it to this machine's credential store". Secrets of any length (including license files) are now
  saved to the macOS keychain intact; previously, values were truncated or saved empty. If an
  earlier activation on macOS seemed to succeed, activate again to save the license properly.
- Opening a folder could land the dashboard on an empty New Workflow instead of the previous or
  most recent session, when the dashboard was slow to load during startup.
- **Copilot context window and tokens on follow-up steps.** A step sent to Copilot's running
  terminal after the workflow had finished (for example a follow-up prompt) showed the previous
  step's context-window size and token counts unchanged. Each step now shows its own token usage
  and the context window as it grows.
- Warnings that include an error now show the error's message in the log instead of `{}`.
- Opening a folder that isn't in a Git repository no longer logs a worktree discovery warning.

## [0.2.0] - 2026-10-20

This release renames many settings and workflow fields. Old keys are not migrated: they are
ignored, and unknown workflow fields now produce a warning. See **Changed** for the full list.

### Added

- **Telemetry.** The VS Code extension now sends operational telemetry (harness and execution
  mode, counts and durations, outcome and error types, versions) through Microsoft's
  `@vscode/extension-telemetry` library. It follows VS Code's `telemetry.telemetryLevel`; set it
  to `off` to turn telemetry off. Prompts, code and AI output are never sent, and the headless
  CLI and `ctrlyoke-mcp` send no telemetry. See the Privacy and telemetry docs page.
- **Workflow files can name their workflow.** A multi-step workflow file's root `name` (or a
  `.prompt.md` file's frontmatter `name`) sets the name shown in the dashboard, recent workflows and
  history; without one, the file name is used as before. Save writes the workflow's current name,
  including a rename made in the dashboard, back to the file's `name`.

- **Language intelligence in the dashboard editor.** ctrlyoke can install and manage language
  servers (Settings > Language Servers, `languageServers.*`), so the workspace file editor gets
  diagnostics, hovers, go-to-definition, find references, rename and code actions, including
  multi-file edits. Symbol completions in prompts use them too, and the configured servers can
  be exported to harness configs.
- **Workflow file intelligence everywhere.** Workflow YAML/JSON files get schema-aware key, value,
  script and prompt-token completions, schema diagnostics, outline hovers and prompt lint, both in
  VS Code and in the dashboard's workspace editor. The prompt editor highlights prompt text as
  Markdown (including fenced code languages), shows `{{var}}` placeholders, and treats inline code
  as literal text.
- **Standalone dashboard server.** `ctrlyoke server` runs the hosted dashboard without VS Code,
  with prompt and symbol completions. **ctrlyoke: Start/Stop Hosted Dashboard Server** are in the
  command palette, and `server.autoStart` starts it when the extension activates.
- **Connect from anywhere (Pro).** `server.publicHostname` adds a Tailscale, dynamic-DNS or public
  address to the generated certificate and the Connect via link/QR code. A new docs page covers
  remote access. The server warns when its TLS certificate doesn't cover the LAN address, and
  Chrome on Android can download the certificate.
- **Multi-select steps.** Select several steps to reorder, recolor, delete, or edit shared prompt
  properties in bulk.
- **Reply to Step.** Right-click a finished step to continue that step's session with a follow-up
  prompt.
- **Templates:** Bug Hunt Loop, Bug Drain Loop and Feature-Driven Loop built-in templates; a
  `model` variable type that follows a harness variable; required variables; and saved default
  values per variable in the new Templates settings tab (`templates.variableDefaults`).
- **Workflow limits and guardrails.** A workflow-level `maxSteps` caps the queue (overriding
  `queue.maxSteps`), and runs stopped by a step, time or retry guardrail say which limit stopped
  them, in the dashboard, CLI and run file.
- **Prior context:** `$previous:N` for the last N outputs, run-address sources that pick an earlier
  run by workflow name and run number (`priorContext.workflow` / `run`), and a `:summary` detail
  (`$previous:summary`, `$step:summary:1,3-5`) with a matching `priorContextDetail` Full / Summary
  choice. Script verdicts are included in prior context.
- **CLI:** new `ctrlyoke status`, `ctrlyoke history steps`, `ctrlyoke history trash`,
  `ctrlyoke about` and `ctrlyoke uninstall` commands; `ctrlyoke history show` gains step selectors,
  filters and paging. Runs render tool calls,
  file edits, commands, user steers and ctrlyoke MCP calls live, matching the dashboard summary.
  `--force` applies run flags to individual steps. `ctrlyoke export` writes a finished run to a
  portable `.ctrlyokerun` bundle with workspace and home paths tokenized and secrets redacted.
- **Pro on headless machines.** `ctrlyoke license status`, `activate` and `deactivate` manage a
  license without the dashboard; the key is read from a hidden prompt or `--stdin`, never an
  argument. `ctrlyoke server` can also activate from `CTRLYOKE_LICENSE_KEY` or
  `CTRLYOKE_LICENSE_KEY_FILE`. On hosts without an OS keyring (containers, headless Linux), the
  license, server token and managed secrets persist in an owner-only `secrets.json` instead of
  living only in memory.
- **Keyboard flow.** A new workflow needs no mouse: Ctrl+N, type the name, Tab, write the prompt,
  Ctrl+Enter. Alt+H/M/R open the workflow's harness, model and resume-session pickers, and
  Alt+Shift+H/M/R open the step footer's pickers.
- Right-click or long-press in the prompt editor and the workspace file editor opens Cut, Copy,
  Paste, Select Word, Select Line and Select All.
- Output rows show their start time, duration and step on hover. New rows fade in and the live
  autoscroll glides, both respecting reduced-motion preferences.
- The status bar shows the ctrlyoke logo with the license tier ("ctrlyoke Pro", "ctrlyoke Free").
- User skills are discovered in `~/.ctrlyoke/skills` and every harness's user skill folder, and
  user agents in `~/.agents` and each harness's user agent folder. Agent and skill tooltips show
  where the copy that runs is saved and list any other copies.
- The editor's token count for a file-reference prompt counts the referenced file's content, and
  the workspace viewer shows the estimate for `.prompt.md` files.
- **Recently deleted.** Every history delete, including Clear all history, now moves runs to a
  per-project trash with an Undo toast; they can be restored for `storage.trashRetentionDays`
  (default 30). Clear all history moved to Settings > General > Run History behind a typed
  confirmation.
- Uninstalling ctrlyoke now removes its status line from the global settings of Claude Code,
  Copilot, Qwen Code and Antigravity, restoring any command you had before, and deletes
  `~/.ctrlyoke/bin/`. The extension does this when VS Code restarts after you uninstall it; for
  the npm CLI, run the new `ctrlyoke uninstall` before `npm uninstall -g ctrlyoke`. While another
  ctrlyoke installation is still in use, the status line is left for it.
- Every harness CLI has a supported-version window: a CLI below the minimum is reported as
  unavailable with its update command, and one below the recommended version is flagged as
  outdated in the harness picker.
- The bundled `ctrlyoke-syntax` skill teaches agents ctrlyoke's reference syntax, and agent
  frontmatter can declare `skills:`. File, range, symbol and commit references cited in a reply
  become clickable links in Output.
- Settings search; output and editor font size settings (`ui.outputFontSize`,
  `ui.editorFontSize`); `ui.wordWrap` for code views; and a theme control for the browser
  dashboard.
- Copy buttons on fenced code blocks, blockquotes and missing-harness install commands.
- Run time is shown on recent workflow rows, run rows and the run summary in one clock format,
  ticking live while running.
- Enterprise licenses show seat usage in the License tab. Codex steps show reasoning summaries and
  token counts for encrypted reasoning. Getting Started walkthrough steps have themed screenshots.
- Workflow and settings files carry a `schemaVersion`, and versioned schemas are published for
  editor validation.

### Changed

- **Renamed settings.** Update `.ctrlyoke/settings.json` by hand; the old keys are ignored:
  - `permissions.statusLineTracking` → top-level `statusLine`, with per-harness formats under
    `statusLine.byHarness.<harness-id>` (for example `claude-cli`)
  - `permissions.allowedExternalFileRoots` → `permissions.trustedExternalRoots`
  - `execution.injectMode` → `execution.reuseRunningTerminal`
  - `execution.maxPromptTimeout` → `execution.maxPromptTimeoutSec`;
    `execution.scriptTimeout` → `execution.scriptTimeoutSec`
  - `execution.strictContextResolution` → `execution.contextResolutionFailure`
  - `ctrlyokeMcpMode` → `execution.ctrlyokeMcpMode`
  - `queue.maxSize` → `queue.maxSteps`;
    `queue.maxWorkflowExecutionTime` → `queue.maxWorkflowExecutionTimeSec`
  - `coordination.maxEntryAgeDays` → `coordination.maxNoteAgeHours` (default 24)
  - `enableDiagnosticLogs` → `diagnostics.verboseLogging`;
    `ui.logRawCliOutput` → `diagnostics.logRawCliOutput`
  - `ui.hideCost` → `ui.showCostEstimates` (inverted)
  - `server.enabled` → `server.autoStart`
  - `commit.prompt` → `commit.systemPrompt`
  - The `off`/`never` values of `ui.stepColorMode`, `notifications.toastLevel` and
    `notifications.events.*` are now `none`.
  - `defaults.worktree` accepts the same `false`, shorthand and object forms as a workflow's
    `worktree`.
- **Renamed workflow fields.** All durations are now in seconds: `timeout` → `timeoutSec` (steps,
  `endCondition`, `preCondition`) and `errorBehavior.retryDelayMs` → `retryDelaySec`.
  `errorBehavior.onError: stop` is now `stopWorkflow`, and `priorContext` run sources use
  `workflow` / `run` instead of `workflowKey` / `runRef`.
- `defaults.resumeSession` now defaults to `true`, so a workflow continues its conversation like a
  chat. The built-in loop templates still set `resumeSession: false`.
- `defaults.harness` now defaults to auto-detect: the first installed harness in alphabetical
  order. Harness pickers are sorted alphabetically.
- One execution of a workflow's final step is now called a "pass" everywhere (`--step final:N`).
- `read_notes` returns only unread coordination notes, and a note expires once it is older than
  `coordination.maxNoteAgeHours` and its author has left the board.
- The hosted server token is scoped to each workspace, so regenerating it no longer breaks every
  saved phone link.
- Prior output references include commands, tool calls and results, search results, file changes,
  and other structured events, consistently across machines. Command output is tail-truncated and
  file reads include only their path and line range.
- Run timeline format v2 drops duplicate prompt and flattened response fields from output records.
  v1 runs still display, including a v1 run continued under v2.
- Copy Output copies the assistant's text; the new Copy Full Output copies the complete structured
  transcript. Script search matches use `matchField: "output"` and come from recorded stdout and
  stderr.
- A prompt sent to a running terminal shows under a "Prompt sent to running terminal:" header in
  Output.
- Inserting, moving or removing steps never rewrites step references in other prompts' text;
  the dashboard warns when an insert shifts them instead.
- The default status line ends with an "edit in ctrlyoke" hint, and its usage field is labeled
  "usage" for every harness.
- `@` file completions come from a workspace file index built in a background worker and stream
  in as you type, covering every Git-visible file instead of stopping at a walk cap.
- The extension and an npm CLI on different versions keep separate history search indexes and
  share a stable `~/.ctrlyoke/bin` status line launcher.
- `.ctrlyoke/` is only created after you opt a folder in, and settings that run programs, or add
  external workspace roots, require approval when they come from workspace settings.
- **Default tool permissions.** The default deny list now targets commands git can't undo or
  that reach beyond the machine: it no longer blocks `rm`/`del`/`Remove-Item`/`rd`/`rmdir`,
  `chmod`/`chown` or `docker rm`/`rmi`, narrows `git reset` to `git reset --hard`, and adds
  `git restore` and `npm`/`yarn`/`pnpm publish`. The starter allow list matches `git status` and
  `git diff` with arguments and adds `git show`, `git mv` and `git rm`. The deny list is not a
  security boundary. Codex and Antigravity no longer warn about the shipped default lists, and
  Codex now enforces `mcp__<server>__<tool>` denials.
- When agents or skills share a name, the copy in the workspace `.ctrlyoke` folder wins, then
  `~/.ctrlyoke`, then harness folders.
- A resumed session is no longer re-sent agents and skills it already received, including when it
  is resumed from another run, workflow, the CLI or MCP.

### Removed

- `general.includeFullDiffsInPriorContext`, `queue.unlimitedMode` (use `-1` limits instead),
  `queue.notifyOnExtension`, and `server.standalonePort`.
- The Clear History item in the workflow dropdown (now in Settings).

### Fixed

- Secrets split across PTY output chunks or other output streams are redacted, workflow hook and
  MCP secrets are no longer granted to script steps, and an unapproved grant with no value warns
  instead of failing.
- Paused workflows stay paused across a VS Code restart, a crashed owner's in-flight step is
  settled so its run can continue, and a recorded step failure no longer also fails the next
  step.
- Script steps and condition scripts are terminated with their whole process tree on cancel or
  timeout, honor `timeoutSec` in headless runs, and report timeouts as timeouts. Exit codes
  compare numerically for `eq`/`ne`, and regex comparisons are time-limited
  (`execution.regexTimeoutSec`).
- Error retries are counted separately from end-condition retries, and retry prompts resolve their
  sources correctly.
- Hook timeouts are honored (and written in seconds for Antigravity); timed-out hook trees are
  killed on Windows; each hook gets its own environment; stale Qwen and Antigravity hook groups
  are cleaned up.
- A harness that rejects a resumed session is retried without resume; Claude subagent prompts are
  no longer recorded as user steers; Copilot, OpenCode, Claude and Codex token and context-window
  usage is reported correctly; failed OpenCode and Antigravity tool calls are surfaced.
- The hosted server authenticates WebSocket upgrades, rejects empty tokens, contains workspace
  viewer paths (including through symlinks and outside links), validates icon colors, and blocks
  saves of redacted or stale files.
- Reconnecting to the dashboard no longer duplicates a running step's output, live terminals
  replay to newly connected clients, and the terminal replay buffer survives panel reconnects.
- Undo restores overwritten files correctly and keeps per-file redo state.
- Managed worktrees land branches the agent committed itself, run setup in the configured script
  shell outside the mutation lock, and release their lease on setup errors.
- `ctrlyoke run`, `rerun` and `append` reject unknown `--harness` values, exit 3 when the harness
  executable is missing, persist `--var` overrides, resolve workflows by exact name, and shut
  down gracefully.
- Commit messages are generated for the SCM repository you clicked, with restricted permissions,
  and large staged diffs are read instead of falling back to unstaged changes.
- Many file-lock, runner-lock and credential-store fixes for Windows (delete-pending `EPERM`,
  torn writes, stale-lock recovery).
- Resuming a session across final-step passes reuses the terminal that holds it, and resuming a
  closed session no longer kills a reusable terminal holding a different conversation.
- `$previous` and `$previous:summary` include a follow-up sent after a step finished.
  `#selection` and `#sym` references work anywhere in files over 512 KB, skipped-reference
  warnings name the reference as typed, and context references that resolve through a link to
  outside the workspace are blocked.
- Completions stay reachable while a reference is typed (`@dir/` queries fall back to a fuzzy
  path match), Backspace deletes a reference chip in one press, and `$step:` completion opens in
  plain YAML prompt values.
- The hosted dashboard no longer stalls on startup, and the extension host does less work
  redacting secrets and scanning snapshots. The workspace file index is bounded by a memory
  budget.
- Ctrl/Cmd+A selects only within the focused panel, output stays rendered when a continuation
  starts on a finished run, and the step list shows each pending step's inherited model for its
  own harness.
- Inline `[mcp_servers]` entries in Codex `config.toml` are parsed, and Qwen file references with
  spaces are formatted correctly.
- Many dashboard fixes, including High Contrast Light preflight commands, narrow and mobile
  layouts, the minimap, modal Escape handling, keyboard navigation in the step context menu, and
  machine deactivation feedback in the License tab.

## [0.1.2] - 2026-09-25

### Added

- The `ctrlyoke` CLI ships inside the extension and is on `PATH` in VS Code's integrated
  terminals and in the harness processes ctrlyoke starts. For other shells and CI it is also
  published to npm as `ctrlyoke` at the same version; **ctrlyoke: Install CLI for Use Outside VS
  Code** types the install command for you.
- The CLI and the extension each record their version, and warn when an npm CLI is older than the
  installed extension.
- Shared run, lock, trust and coordination state carries a schema version. An older ctrlyoke
  refuses to write state created by a newer one instead of silently dropping fields.
- History search: `ctrlyoke history` commands on the CLI, plus regex and deep search in the
  dashboard drawer, with results streamed as they're found.
- Fuzzy-ranked file and symbol completions, with the matched characters highlighted.
- End-condition scripts compare stdout/stderr through an explicit operator.
- Prepare a run without starting it, final-step progress on workflow rows, and parallel-group
  highlighting in the prompt chip rail.

### Changed

- The `passthrough` permission mode is renamed to `none`, and `none` no longer escalates to
  bypass.
- The harness portability report is now a compatibility accordion.
- History search streams its index instead of holding it in memory.

### Fixed

- Steps wait for harness background tasks to finish, and the dashboard shows why a step is held.
- Interactive steps whose CLI exits non-zero before completing now fail instead of hanging.
- `ctrlyoke run` picks the harness from the workflow instead of defaulting to Copilot CLI.
- `--no-color` disables colored CLI output.
- Codex session logs are read from `CODEX_HOME`, and OpenCode resumes interactive prompts through
  its plugin.
- Headless output and session IDs survive stream-chunk boundaries, including multi-byte UTF-8.
- A cancelled headless run no longer leaves an orphaned harness process.
- The runner lock hands off cleanly between consecutive runs.
- MCP tools refuse operations they can't perform instead of reporting success.
- Many dashboard fixes: undo for workflow properties and step reorders, status-badge flicker,
  context-window gauge restore, and mobile layout of the dry-run dialog.

## [0.1.1] - 2026-09-17

### Changed

- Save As now creates a portable workflow bundle by copying generated attachments into a sibling
  `<workflow>.assets/` directory and inlining lone generated prompt files. The new ignore rules do
  not untrack files already committed; the only migration gap is a new screenshot added to an
  already-committed workflow that is never re-saved.
- `.ctrlyoke/settings.json` is tracked by default as project configuration. `server.certPath` and
  `server.keyPath` remain machine-local paths and should be configured separately on each machine.

## [0.1.0] - 2026-05-12

Initial release.

### Added

- Multi-harness execution: Copilot CLI, Claude Code, Codex, OpenCode, Qwen Code, and Antigravity CLI
- Parallel workflow execution with independent pause, resume, and cancel per workflow
- React dashboard with CodeMirror 6 prompt editor, live output viewer, and embedded terminal
- Script-based end conditions with retry logic, timeout protection, and template variable substitution
- Dynamic workflows via MCP tools — the AI can append steps to a running workflow at runtime
- Agent injection via `.agent.md` files and per-prompt `agent:` field
- Skills injection with per-prompt `skills:` field
- IntelliSense completions for `@file`, `#file:`, and `#sym:` references with gitignore-aware filtering
- Output history with run selector and persistent per-run snapshots
- Workflow templates: blank, simple-feature, fix-tests, and full-feature
- Multi-format workflow files: `.ctrlyoke.yaml`, `.ctrlyoke.json`, `.prompt.md` with unified JSON Schema validation
- Status bar showing real-time execution state
- Standalone CLI binary (`ctrlyoke run`, `ctrlyoke validate`)
- MCP server binary (`ctrlyoke-mcp`) for tool-based queue operations from AI assistants
- Variable substitution with `--var key=value` flag and `{{varName}}` placeholders in workflows
- Per-prompt session management with three-tier resolution (prompt > workflow > global)
- Side-by-side diff view for comparing AI-generated changes
- Stale-state recovery with atomic file locking and PID-based runner detection
