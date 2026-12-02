# Sub-workflow child runs belong to their parent run

**Status:** decided, not started. Sub-workflows are unreleased, so nothing here needs a
compatibility path for existing child lineages, the `subWorkflowRuns` JSON, MCP descendant
arguments or CLI child addressing. Released formats (run file, timeline, descriptor) only gain
additive content; check each phase against "Persisted state" in `CLAUDE.md`.

Supersedes the earlier child-editing and file-snapshot proposals (never committed). Changes
the started-wrapper read-only rule and test-run placement in
`dev/backlog/INLINE_WORKFLOW_PROJECTION_DESIGN.md`; update that doc as each phase lands.
Related, independent: `dev/backlog/SYNC_WITH_FILE_PLAN.md`.

## Why

Today a child has two homes. Its **definition** lives in the parent (an inline step, or the
file a step names), but its **run** is a separate lineage with its own descriptor, definition
copy, run numbering, trash and retention rules, linked by `parentLineage` / `childLineages` /
manifest `parentRun`. Nearly every sub-workflow bug and most of the planned work comes from
keeping those consistent:

- ENOENT after deleting a child; the delete rules (`ChildLineageDeleteError`); the Re-run
  refusal on child lineages; "Started by" resolution when the parent isn't in the recent list;
  the ancestor walk for the breadcrumb (`resolveAncestorRuns`, `RunSummary.ancestorRuns`).
- Deleting a child's last run trashes the lineage; the parent's index then allocates a
  duplicate, and restoring the old one leaves an unlinked top-level copy.
- A follow-up appended in a finished child changes only the child's copy; the next parent run
  loses it. Fixing that with write-back needs op replay, two-way undo, drift handling and a
  "changed after it ran" mark.
- Two screens for one thing: the inline workflow view on a run and the child run view, with two
  breadcrumbs (`InlineBreadcrumbBar`/`InlineProjectionBreadcrumb` vs `ChildRunBreadcrumb`) and
  links between them.

## The model

1. **One definition.** A child's definition exists only in its parent run: the inline step's
   `workflow` object, or, for a file child, the file's contents recorded on the parent step when
   it launched (see "File children"). A child run stores **execution only**: per-step runtime
   keyed by `stepId`, its root runtime, launch record, timeline and output. Appending, editing,
   removing or reordering steps in a child (dashboard, CLI, MCP) edits the parent run's step
   directly. Re-run and **New Run (Don't Start)** of the parent carry it, exactly as for a
   top-level run.
2. **One view.** Opening an inline step on a parent run is the child:
   - on a draft or unstarted run: the editable definition, empty output pane (as today);
   - on a run where the step has run: the child run's output and steps, and you can append
     follow-ups like any finished top-level run. Steps that already ran stay read-only, as at
     the top level; **Edit in a new run** on the view prepares a new parent run (reusing an
     unstarted one) and reopens the same inline path in it, editable.

   You still drill down level by level, and the breadcrumb bar still shows where you are.
   What changes is that there is one breadcrumb, built from the address, instead of today's
   two (the inline-view one and the child-run one) plus the banners and links that hop
   between them.

3. **Stored inside the parent run.** Child runs live under the parent run's directory. Deleting,
   trashing, restoring, pruning or exporting a parent run takes its children with it. Ancestry
   comes from the path. Nothing indexes children at lineage level.
4. **No dropdown rows for children.** The workflow dropdown lists top-level workflows only. A
   child is reached through its parent's step, the breadcrumb, or the step's runs list.

## Layout and addressing

```
run-<ts>/
  workflow.ctrlyoke.json, manifest.json, events.jsonl, …      (parent run, unchanged)
  children/
    <stepId>/1/                 queue step, attempt 1
    <stepId>/2/                 the same step relaunched in this parent run (retry, continue)
    final-<pass>/1/             finalStep pass N (1-based)
    <memberStepId>/1/           parallel member (members already have their own stepId)
      run.json                  child execution state: root runtime, stepRuntime{stepId}, launch record
      manifest.json, events.jsonl, live-usage.json
      children/…                grandchildren, same shape
```

- **Segments.** Level 1 uses the carried `stepId` or `final-<pass>`; deeper levels use the
  positional ids inline paths already use (I10). Each segment directory holds numbered
  **attempts**: every launch of that step in this parent run.
- **Address.** Extend the INLINE view address (`{workflowKey, kind: "inline", base,
inlinePath}`) rather than adding a kind: when `base` is a RUN, an optional per-level
  `{pass?, attempt?}` selects which execution the view shows (default: latest attempt; for
  `finalStep`, latest pass). That one address drives the merged view, the breadcrumb, MCP and
  the CLI. A `ChildRunAddress` helper converts it to the directory path.
- **CLI spelling (proposal).** `--run <runRef> --child <segment>[/<segment>…][#<attempt>]`,
  e.g. `--child final-2/p3#1`. `history steps`, `continue`, `append`, `read-output` accept it.
- **`WorkflowPaths`.** New builders and parsers for nested run dirs
  (`parseRunArtifactPath`, `parseWorkingFileAddressFromPath`, `definitionAnchorLayout`,
  `runArtifactStem` assume three levels today). Every scanner that walks `.runs/*/run-*` must
  recurse into `children/`: history search and its rebuild worker, workspace stats, lifetime
  usage, project-state inspection and the external watch glob (`*/runner.json`).
- **Attempts today.** Nothing retries a workflow step (`attemptIndex` is always 0 and `onFail`
  has no `retry`), and a continue after a stop or failure resumes the recorded child (D6,
  `resolveRecordedChildRun`). A second attempt comes from a "continue from step N" rewind,
  which clears the step's `_runtime`, or from D6 relaunching because the recorded child is
  missing, foreign or was launched from a different file. The parent step's runtime must
  therefore record its attempts (and, for `finalStep`, its passes). Today `finalStep` has one
  runtime slot, so each pass overwrites the previous pass's `childRunRef`.
- **Locks.** One runner lock per top-level run tree. The lock file stays where it is
  (`.runs/<workflowKey>/runner.json`, one per lineage, naming the executing run) and gains the
  list of executing child addresses in that run (additive to lock schema 2). Today every child
  `WorkflowInstance` takes its own child lineage's lock (`RunnerLockCoordinator.reserveLineage`).
  An in-process child instead registers on the root holder's lock and shares its owner token. A process executing anything in the tree holds it. A child
  follow-up or direct continue while the parent executes in the same process goes through that
  live parent; while another process holds the tree, it's refused, as for any executing run.
  The stop-request sentinel (today one file per owner token, `stopRequestPath`) gains an
  optional target address, so a stop can name one child.

## Execution: the joined view

- **Loading a child** builds its definition from the parent run's step (inline: the step's
  `workflow`; file: the recorded snapshot), layers the inherited settings (`layerInlineRoot`,
  pure), then the launch record (settings defaults applied at launch, `--var` overrides,
  parent definition revision). The launch record replaces the settings-defaulted keys
  `PromptFileLoader` writes into a child's root today, so a resume after a settings change
  still runs with what it launched with.
- **Runtime files.** The child writes only `run.json` (`stepRuntime[stepId]` + root runtime)
  from `WorkingFileManager.writeQueueState`; it never writes a definition. A shared
  **join-on-read** helper presents `steps[i]._runtime` to the ~30 run-file readers
  (`RunViewPublisher`, `StepStatusDerivation`, `GlobalWorkflowStatusService`,
  `HistoryInspectionCommands`, …) so most stay unchanged.
- **Mutations.** `RunContinuationService` (shared by CLI and MCP) and the orchestrator's
  `applyRunAddressedMutation` / `dispatchDefinitionMutation` gain a child arm: resolve the
  parent run and inline path, join the child's runtime for the guards (`hasStarted`,
  `assertEditableDuringExecution`, reorderable indices, `assertStartedStepPositionsPreserved`),
  and commit the change to the parent run's step. Lock order: parent run file, then child
  `run.json`; never the reverse. The parent's own guards get a nested-path exception: a started
  wrapper's definition may change only through this arm, only below the child's executed steps.
- **Running parent.** The write goes to the parent run file under its file lock, through the
  anchored writer, with a revision bump; a live parent adopts it on its next flush, and a
  parent edit made against the older revision is refused and resynced (proved by the probe in
  "Phase 4 spike"). The tree lock still decides who may _execute_ the child: a follow-up that
  runs a step needs this process to own the tree, as for any executing run.
- **Undo.** A child-view undo becomes a wrapper replacement in the parent run, checked by
  `assertUndoRedoPreservesExecutedSteps` against the child's runtime. The child queue's
  in-memory `runtimeArchive` stays where it is.
- **`finalStep`.** All passes share `finalStep.workflow`, so a follow-up appended in pass N's
  child changes later passes. Intended.
- **Parallel members** launch from the definition prepared at group preflight; once the group
  starts its members are started steps, so the preflight copy and the parent can't diverge.
- **Resume/continue** of a child rebuilds from the parent step at the parent revision recorded
  in the launch record, then continues as today (`executeContinuationAtRun`).
- **Re-run** applies only to top-level runs. A child is re-run by re-running its parent;
  `seedNewRun`'s child refusal goes away because children are no longer lineages.

## File children

A file child's definition is read and validated once at launch and recorded on the parent run
step as **`resolvedWorkflow { definition, sourcePath, sourceHash, loadedAt }`**, per pass and per
member like other launch data.

- **Run-file only, anchored, never authored.** It's part of the run file's definition anchor
  (unlike `_runtime`, which anchors skip, so an external edit would go undetected and the next
  runtime flush could erase it). Save, Save As, **Extract to file…** and `seedNewRun` strip it,
  so it never reaches the user's workflow file and every new parent run reads the file again.
- **Same path as inline.** `SubWorkflowLauncher.startChild` launches both through
  `loadFromMemoryOrThrow`. The snapshot carries "file rules": the child keeps its own execution
  defaults, variables, trusted roots and file metadata (no inheritance), and resolves relative
  paths (scripts, `@` references, nested `workflow:` paths) against `sourcePath`'s directory.
  Group preflight's existing parse (`request.source.parsed`) becomes the snapshot.
- **Follow-ups** in a file child edit the snapshot in that parent run. The file is never
  written. The parent step row shows the snapshot's step count.
- **Test run** works on file children: the target is the snapshot.
- **Dry Run** before launch still reads the file.

## Test runs

Test runs test a definition, not a run, so they don't fit under a parent run. They stay hidden
lineages (`testRunLineages` / `testRunOf`) with their own full definition, unchanged by this
plan. The merged view's Run slot on any inline path, started or not, is the existing inline
Test run; the child-run test resolution added in `ab3c2bc3c` (`RESOLVE_CHILD_RUN_TEST`,
`useChildRunTestSlot`, `fromChildRun`) is deleted.

## Dashboard

- **Delete:** the dropdown's child disclosure (`WorkflowList` `ChildLineageDisclosure`,
  `WorkflowSwitcher` child tree, `RecentWorkflowTree.ts`, `RecentWorkflowCatalog`
  parent-link resolution), **Started by** in `RunSummaryRow`, `ChildRunBreadcrumb`,
  `useDisplayedChildRun`, `unavailableRunKeys`, the child-run Test run slot, the "Open the
  child run" banners/links in `InlineProjectionBanners`, `SubWorkflowStepFields`,
  `InlineWorkflowSummaryCard`, and the sub-workflow labels they used.
- **One breadcrumb** (`BreadcrumbTrail` and the breadcrumb bar stay; `ChildRunBreadcrumb` and
  the bar's child-run branch are folded into it): root run → each inline level, each crumb
  navigating to that level, with pass/attempt shown when there's more than one. **Back** goes
  up one level.
- **Child summary rows in the parent's output pane.** Today the parent's output shows only a
  one-line status message when a child settles (`SUB_WORKFLOW_SETTLED` rendered by
  `outputProjection.ts`). Replace it with a summary row per child attempt, placed where the
  workflow step's output belongs, modelled on `ParallelGroupHeaderRowView`:
  - the child's name, status icon, pass/member label, and `steps run / total`;
  - duration, tokens and cost, summed over the child's attempts, as step headers show them;
  - the last line of the child's final response (or the failure message), collapsed to one line;
  - worktree branch and merge outcome, and conflict files, which the status message shows today;
  - a **View N changes** button (`PromptChangesButton`) over the child's file changes, opening
    the same changes view a step or parallel group opens, scoped to that child attempt, with
    Undo and Redo. Undo works the same wherever the view is opened from; it goes through the
    existing `UndoRedoCoordinator` with the child attempt's address, so the existing rules
    apply unchanged: refused while the run tree executes, conflict handling when later steps
    (in the child or the parent) touched the same files, and refused for changes made in a
    managed worktree whose directory has been removed (the same as a top-level worktree run
    today; `validateRecordedWorktree`);
  - **Open →**, which drills into the child (the merged view at its address);
  - a "+N follow-ups" note when steps were appended in the child after it settled.

  The row is live while the child runs (current step and its activity line), from the child's
  own runtime, which the parent's view publisher can read directly because the child lives in
  the parent run's directory. Nested children appear only as a count on their parent's row;
  drill down to see them. A step that failed before a child existed keeps the failure message
  in the row.

- **Runs of this step** on a workflow step row (replacing **Open run →**): the step's child runs
  in this parent run (attempts, passes) and, below, in the lineage's other runs, newest first,
  built by listing the parent lineage's runs. Selecting one opens the merged view at that
  address.
- **Attention badge** on the parent's dropdown row while any descendant needs input (waiting on
  a terminal, paused for usage, awaiting a decision), since children no longer have rows.
- **Deleting a child run** (from the runs list) removes that attempt's directory only; the
  step's definition is untouched. The step shows the remaining attempts, or none.

## CLI and MCP

- `history list` drops child nesting (test lineages keep `--include-tests`).
- `run --json` `subWorkflowRuns` entries become `{ child: <segment path>, attempt, status,
subWorkflowRuns? }` under the parent's `{workflowKey, runRef}`: a tree, so a CI script sees
  grandchildren without a second call.
- MCP `read_output` / `workflow_status` select descendants by child path; "a parallel member
  can read only descendants of steps before its group or of its own step" becomes a path-prefix
  check. `workflow_status` reports running descendants nested under the parent.
- `GlobalWorkflowStatusService` stops listing children as lineages; it nests them.

## Bundles, trash, retention

- Exporting a run includes its `children/`. Importing a bundle restores the tree; ancestry is
  the path, so nothing to strip.
- Trash and retention act on the run directory; a run with any live or paused descendant
  can't be trashed or pruned (one guard replacing `isNeededByResumableParent`,
  `assertNotIndexedChildLineage` and the lineage-tree cascade). Restore brings children back.
- `HistoryTrashTypes.parentWorkflowKey` and existing child lineages on disk: development data
  only (unreleased). Leave the field readable; no migration of old child lineages. They appear
  as ordinary hidden lineages until deleted.

## Phases

Each phase leaves `main` working.

1. **Address and layout.** `ChildRunAddress` on the INLINE address, `WorkflowPaths` nested
   builders/parsers, scanners recursing into `children/`, tree runner lock.
2. **Storage relocation.** Launch children under the parent run directory, still with a full
   definition in their own run file (temporarily self-contained). Delete the child lineage
   index (`resolveChildLineage`, `ChildLineageReservation`, the CHILD entry of
   `HIDDEN_LINEAGE_INDEXES`, `isIndexedChildLineage`), the child half of the trash cascade and
   child retention. Test lineages share `resolveIndexedLineage`, `collectChildLineages`,
   `moveLineageTree` and `isIndexedHiddenLineage`, so those stay for tests. Also delete `RunSummary` ancestry and
   `RunSummaryCache.resolveParentRun`. Bundles include children.
3. **Dashboard, CLI, MCP.** Remove dropdown rows and Started by; merged view with one
   breadcrumb and **Edit in a new run**; child summary rows in the parent's output pane;
   runs-of-this-step list; attention badge; new CLI and MCP addressing; `subWorkflowRuns` tree.
4. **One definition** (its first round is the rest of the spike; see "Phase 4 spike"). Runtime-only `run.json`, join-on-read helper, child mutation arm into the
   parent run, undo, nested-path exception to the parent's guards, launch record.
5. **File snapshots.** `resolvedWorkflow`, one launch path, Test run on file children.
6. **Docs and cleanup.** `docs/workflows/sub-workflow-steps.md` (child history, viewing and
   editing a child, follow-ups, deleting), `docs/guide/dashboard.md`, `docs/cli/ctrlyoke.md`,
   `docs/cli/ci.md`, `docs/reference/mcp-tools.md`, `run-files.md` (generated), changelog Added
   entries rewritten to the new behaviour; `scripts/find-dead-methods.mjs` pass.

## Size (from the sizing survey, 2026-12-02)

- **Storage and lineage:** ~25 production files, ~900 LOC deleted and ~1,200 new or rewritten;
  `WorkflowPaths` and the scanners are the risky part.
- **Execution and definition:** the largest piece, ~5–7k LOC touched; the joined-view guards
  and the two-lock write into a running parent are the main risks.
- **Dashboard, CLI, MCP:** ~1,100 LOC deleted, ~900 rewritten, ~150 new.
- **Tests:** 40–60 files, ~6–9k lines rewritten; the heaviest are
  `subWorkflowHost.integration.test.ts`, `cli-subworkflow.integration.test.ts`,
  `WorkingFileManager.test.ts`, `WorkflowInstance.test.ts`, `InlineProjectionService.test.ts`,
  `McpServer.test.ts`, `ChildLineageLifecycle.test.ts` (deleted), `CliJsonResultBuilder.test.ts`.
- Overall: several weeks of focused work across ~6 commits or more.

## Resolved questions

- **CLI spelling:** `--run <runRef> --child <segment>[/<segment>…][#<attempt>]`, e.g.
  `--child final-2/p3#1`. A missing `#attempt` means the latest attempt; a `final-<pass>`
  segment is required for a `finalStep` child (no "latest pass" default, since passes are
  separate children, not retries). `history steps --run <ref>` lists each workflow step's
  child segments and attempts, so the spelling can be copied rather than typed.
- **Child timelines stay separate files** (`children/…/events.jsonl`). Every timeline reader
  already works per run, deleting one attempt removes exactly its output, and a live child's
  tail doesn't contend with the parent's writer. The parent's timeline keeps only the launch
  and `SUB_WORKFLOW_SETTLED` events, which feed the summary row.
- **`subWorkflowRuns` is a tree** (see CLI and MCP).
- **No confirmation for a follow-up while the parent runs later steps.** It's ordinary for a
  conversation to continue, so blocking it adds friction for no safety gain. Instead the child
  view shows a note ("The parent has continued past this step; this follow-up changes this
  step's definition for the next run of the parent, not what the parent already used"), and the
  parent's summary row shows "+N follow-ups".

- **Undo from the parent's summary row** is allowed (see Dashboard).

## Phase 4 spike

Phase 4 carries most of the risk, so its biggest unknown was probed before the redesign
starts (2026-12-02). The rest of the spike becomes phase 4's first round.

### Probed: a running parent does not clobber a nested write

Two tests in `src/test/unit/WorkingFileManager.test.ts` ("a trusted write to a started step's
definition while the run executes"), on a real `PromptQueue` with a run file whose step 1 is a
completed inline workflow step and whose step 2 is running:

- A second writer appends a step to the wrapper's `workflow.steps` through the definition
  anchor and bumps `definitionRevision`. The parent's next runtime flush keeps the nested
  step and the new revision, keeps the wrapper's own `_runtime`, and the live queue adopts
  the change in memory.
- A parent edit made against the older revision (`replaceStep` on a pending step) is refused
  as a revision conflict, leaves the nested change on disk, and resyncs the queue, so a retry
  lands.

**Why:** a runtime flush is disk-authoritative for every step's definition, started ones
included (`PromptQueue.mergeDiskSteps` takes the disk step and only the memory `_runtime`),
and local definition mutations are rejected when disk moved past their base
(`persistDefinitionMutationDirect`). This is the same mechanism MCP appends to a running run
already rely on. So a child's follow-up can be committed into the parent run file under the
parent's file lock, through the anchored writer, without a carve-out in the parent's writer
and without routing through the live instance. The two probe tests stay as regression tests
for the invariant phase 4 depends on.

What still needs a guard: the static mutators (`mutateRunDefinition`, `appendStepsToRun`)
refuse a run in an in-flight state, and the started-step checks refuse a started wrapper. The
child arm needs its own entry point that allows exactly a nested-path change below the child's
executed steps while the parent runs.

### Remaining spike scope, now phase 4's first round

1. A child run writes only `run.json` (runtime keyed by `stepId`); its definition is rebuilt
   on load from the parent run's step plus the launch record.
2. The join-on-read helper, used by `RunContinuationService`'s guards for that one path.
3. `append` addressed to the child, committed into the parent run's step, with the parent idle
   and with it running.
4. The child continues and runs the appended step; the parent's next **New Run (Don't Start)**
   contains it.
5. Undo of that append from the child view.

It settles the lock order between the parent run file and the child's `run.json` (parent
first), whether the guards work on a joined view without rewriting each one, and whether the
rebuilt definition matches what launched (settings defaults, `--var` overrides, inherited
layer).

**If that round fails,** fall back to keeping the child's own definition copy (phase 2's layout
made permanent) plus a write-back of child definition changes into the launching parent run.
The probe above shows the write-back half is safe. Phases 1–3 and 5 stand either way.

## Progress

### Done

- **Pre-work (before the orchestrated rounds):** plan (`aacdb737b`, `3e07d690f`) and the phase 4
  probe tests (`da791e32c`). Baseline `npm test` green on 2026-12-02.

### Next

Rounds are a forecast and are re-planned every pass.

1. **Round 1 (queued 2026-12-02): foundations and the phase 2 design.**
   - Child-run address and paths: `ChildRunPath` / `ChildRunAddress` types; segment and
     `--child` spelling format/parse; `WorkflowPaths` nested builders and _new_ tree-aware
     parsers; a recursive child-run enumerator. Pure, nothing launches children there yet.
   - Phase 2 design note (`dev/backlog/SUB_WORKFLOW_CHILD_RUNS_PHASE2_DESIGN.md`): how a
     relocated child is identified and addressed while phases 2–3 land, the inventory of
     every consumer of a child's `{workflowKey, runRef}`, the tree-lock design, the per-pass
     and per-attempt record on the parent step, and a step breakdown. The orchestrator folds
     it into this spec.
2. **Round 2: tree lock and scanners.** Lock record and `RunnerLockCoordinator` sharing for
   in-process children; per-address stop requests; scanners (history search and rebuild
   worker, workspace stats, lifetime usage, project-state inspection, retention, trash
   sizing, definition anchors) recurse into `children/`. Dormant until round 3 switches
   launching over.
3. **Round 3: storage relocation (phase 2).** Launch children under the parent run, with the
   run-address plumbing the design note prescribes; parent-step attempt/pass records;
   delete the child half of the lineage index, the trash cascade, child retention, and
   ancestry (`RunSummary.ancestorRuns`, `RunSummaryCache.resolveParentRun`); bundles
   include `children/`. Test lineages keep their machinery.
4. **Rounds 4–5: dashboard, CLI, MCP (phase 3).** Dropdown/Started-by removal and the merged
   view with one breadcrumb first; then summary rows, runs-of-this-step, attention badge,
   `--child` addressing, the `subWorkflowRuns` tree.
5. **Rounds 6–7: one definition (phase 4)**, opening with the remaining spike scope.
6. **Round 8: file snapshots (phase 5).**
7. **Round 9: docs and cleanup (phase 6), then a requirement-by-requirement audit.**

### Decisions

- **Phase 1 is split.** The pure address/path layer lands first. The tree lock and the scanner
  recursion move to round 2, because nothing is stored under `children/` until relocation and
  each scanner's result needs the child address shape that the phase 2 design fixes.
- **Existing three-level parsers keep their behaviour.** `parseRunArtifactPath`,
  `parseRunFilePath` and `parseWorkingFileAddressFromPath` keep returning `undefined` for a
  nested path. Tree-aware parsers are new functions. A caller handed a child path must never
  mistake it for the parent run, so each caller opts in when it is converted.
- **The view address change waits for phase 3.** The INLINE address gains its per-level
  `{pass?, attempt?}` selection in phase 3, together with the view that consumes it. Phase 1
  only provides the `ChildRunAddress` conversion helpers.
- **`--child` spelling generalised.** Any segment may carry `#<attempt>` (e.g.
  `final-2#1/p3#2`); a segment without one means its latest attempt. The spec's form is the
  special case of only the last segment carrying it.
- **Open question for Nathan:** none yet.
