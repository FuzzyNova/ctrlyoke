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

   One breadcrumb, built from the address. The "Open the child run" banners and links go.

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
- **Locks.** One runner lock per top-level run tree (the root run's `runner.json`), naming
  every executing address in it. A process executing anything in the tree holds it. A child
  follow-up or direct continue while the parent executes in the same process goes through that
  live parent; while another process holds the tree, it's refused, as for any executing run.
  The stop-request sentinel moves to per-address entries in the same place.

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
- **Running parent.** If the parent instance is live in this process, the write goes through
  it. If it's live in another process, the tree lock refuses. A conflicting parent write
  surfaces as the existing revision conflict.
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
- **One breadcrumb** (`BreadcrumbTrail` stays) from the address: root run → each inline level,
  with pass/attempt shown when there's more than one.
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
- `run --json` `subWorkflowRuns` entries become `{ child: <segment path>, attempt, status }`
  under the parent's `{workflowKey, runRef}`.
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
   index (`resolveChildLineage`, `ChildLineageReservation`, `collectChildLineages`,
   `isIndexed*`), the trash cascade and child retention, `RunSummary` ancestry and
   `RunSummaryCache.resolveParentRun`. Bundles include children.
3. **Dashboard, CLI, MCP.** Remove dropdown rows and Started by; merged view with one
   breadcrumb and **Edit in a new run**; runs-of-this-step list; attention badge; new CLI and MCP
   addressing; `subWorkflowRuns` shape.
4. **One definition.** Runtime-only `run.json`, join-on-read helper, child mutation arm into the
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

## Open questions

- CLI `--child` spelling and whether `#attempt` defaults to latest (proposed: yes).
- Do child timelines stay separate files (`children/…/events.jsonl`, proposed) or append to the
  parent's?
- `subWorkflowRuns` also listing grandchildren, or direct children only (today: direct)?
- Does a child follow-up while the parent is executing later steps in the same process need a
  confirmation ("the parent has already used this step's output")?
