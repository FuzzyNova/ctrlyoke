# Sub-workflow child runs belong to their parent run

**Status:** implemented (2026-12-05). Phases 1–6, the closing audit and its follow-ups landed; see Progress. Sub-workflows are unreleased, so nothing here needs a
compatibility path for existing child lineages, the `subWorkflowRuns` JSON, MCP descendant
arguments or CLI child addressing. Released formats (run file, timeline, descriptor) only gain
additive content; check each phase against "Persisted state" in `CLAUDE.md`.

Supersedes the earlier child-editing and file-snapshot proposals (never committed). Changes
the started-wrapper read-only rule and test-run placement in
`dev/backlog/INLINE_WORKFLOW_PROJECTION_DESIGN.md`; update that doc as each phase lands.
Related, independent: `dev/backlog/SYNC_WITH_FILE_PLAN.md`.

**Companion:** `dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE2_DESIGN.md` is the reviewed detailed
design for phases 1–2 (round 2–3 steps): the consumer inventory, `RunAddress`, parent-step
records, the tree lock, scanners, deletions and persisted-format impact. Where it and this spec
differ, this spec's **Decisions** win; otherwise implement phase 2 from it.
`dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE3_DESIGN.md` is the same for phase 3 (rounds 8–9):
the INLINE `levels`, `InlineChildRunResolver`, frame modes, one breadcrumb, summary rows,
child undo, runs-of-this-step, attention badge and the CLI/MCP gaps. Its §8 is the step
breakdown; its §10 amendments are applied below.
`dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE4_DESIGN.md` is the same for phase 4 (rounds 15–18),
as corrected by the Decision "Phase 4 design note review (round 14)"; its §12 amendments were
applied to the body above in the round 20 review.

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

1. **One definition.** A child's definition exists only in its **root** run's file: the inline
   step's `workflow` object, or, for a file child, the file's contents recorded on the parent
   step when it launched (see "File children"). A nested child's definition is a wrapper nested
   inside its ancestors' wrappers (a file child's wrapper holds its snapshot,
   `resolvedWorkflow`, in the same place). A child run stores **execution only**: per-step runtime keyed by the step's stable
   inline id, its root runtime, timeline and output; the launch record is in its manifest.
   Appending, editing, removing or reordering steps in a child (dashboard, CLI, MCP) edits the
   root run's file directly; lock order is the root run file, then the child's `run.json`.
   Re-run and **New Run (Don't Start)** of the parent carry it, exactly as for a top-level run,
   for an inline child; a file child's follow-ups stay in that run, since every new run reads
   the file again.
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
    <step12>/1/                 queue step, attempt 1 (<step12>: first 12 hex of its stepId)
    <step12>/2/                 the same step relaunched in this parent run (retry, continue)
    final-<pass>/1/             finalStep pass N (1-based)
    <member12>/1/               parallel member (members already have their own stepId)
      run.json                  child execution state: root runtime, stepRuntime{id} keyed by stable
                                inline id, finalStepRuntime, child-local timelineRevision
      manifest.json             launch record in launchContext.definitionInputs
      events.jsonl, live-usage.json
      children/…                grandchildren, same shape
```

- **Segments.** Level 1 uses the carried `stepId`'s 12-hex short form (see Decisions: Windows
  path length) or `final-<pass>`; deeper levels use the launching step's stable inline id
  (`p3`), persisted in the run file's inline body. Each segment directory holds numbered
  **attempts**: every launch of that step in this parent run.
- **Stable inline ids.** Each inline step's id and each group's id is persisted as
  `_runtime: { stepId }` / `_runtime: { groupId }` in the run file's inline bodies: anchored,
  run-file only, stripped by Save, Save As, Extract and `seedNewRun`. A new step gets the next
  unused id, never a recomputed one.
- **Every child is joined (phase 5).** File children, and every child below one, store only
  `run.json` like inline ones; their definition is the wrapper's `resolvedWorkflow`. A child
  directory with no readable `run.json` (including the self-contained children phases 2–4
  wrote, development data) is an unreadable child: skipped with a warning where children are
  listed, refused with a clear error where it is addressed (phase 6).
- **Address.** Extend the INLINE view address (`{workflowKey, kind: "inline", base,
inlinePath}`) rather than adding a kind: when `base` is a RUN, an optional per-level
  `{pass?, attempt?}` (`levels`) selects which execution the view shows. Default: the attempt
  the step's runtime records; with none (never launched, or rewound) the step shows its
  definition, and earlier attempts stay reachable from the breadcrumb and **Runs of this
  step**. For `finalStep`, the view defaults to the latest pass. The address keeps its kind;
  each frame is in **definition** or **run** mode depending on what is on disk. That one address drives the merged view, the breadcrumb, MCP and
  the CLI. A `ChildRunAddress` helper converts it to the directory path.
- **CLI spelling.** `--run <runRef> --child <segment>[/<segment>…][#<attempt>]`, e.g.
  `--child final-2/p3#1`. `history show`/`history steps` accept it; from phase 4 so do
  `continue`, `append` (which always continues) and `step edit|remove|reorder`; `rerun --child`
  stays refused. `CTRLYOKE_WORKING_FILE` inside a joined child names its `run.json`. There is no `read-output` command:
  `history show --child --step` covers it.
- **`WorkflowPaths`.** New builders and parsers for nested run dirs
  (`parseRunArtifactPath`, `parseWorkingFileAddressFromPath`, `definitionAnchorLayout`,
  `runArtifactStem` assume three levels today). Every scanner that walks `.runs/*/run-*` must
  recurse into `children/`: history search and its rebuild worker, workspace stats, lifetime
  usage, project-state inspection and the external watch glob (`*/runner.json`).
- **Run address.** Engine code addresses a run as `RunAddress = WorkflowRunAddress |
ChildRunAddress`, where `ChildRunAddress` is the root `{workflowKey, runRef}` plus a non-empty
  `child: ChildRunPath` and `WorkflowRunAddress.child?: undefined`, so the compiler refuses a
  child address wherever only a top-level run is handled (design note §2).
- **Parent-step record.** The attempt directories are the attempt list. The step's `_runtime`
  records only the attempt its current execution refers to: `childRun?: {attempt,
resolvedWorkflowPath?}` on a queue step or member, `childRunsByPass?: {[pass]: …}` on the
  finalStep slot. A new attempt is `1 + max(existing)`, published by renaming a staging dir;
  `childWorkflowKey`/`childRunRef` stop being written (design note §3).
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
  optional target address, so a stop can name one child. Concretely (design note §4): the lock
  gains `executingChildren?: ChildRunPath[]`; a child's `RunnerLockCoordinator` runs in member
  mode on the root's lease (register/unregister, no acquire, no lock heartbeat, no stop
  polling); one `lockCovers(lock, address)` helper answers "is this address executing"; stale
  reclaim and startup recovery also stop active children in the reclaimed run's tree.

## Execution: the joined view

- **Loading a child** builds its definition from the parent run's step (inline: the step's
  `workflow`; file: the recorded snapshot), layers the inherited settings (`layerInlineRoot`,
  pure), then the launch record (settings defaults applied at launch, `--var` overrides,
  parent definition revision). The launch record is in the child manifest's
  `launchContext.definitionInputs`, anchored by `launchContextHash` (which a joined child must
  have); `run.json` holds runtime only. Settings defaults overwrite their keys. A wrapper body
  hash and a builder version are recorded; a built-hash mismatch on an unchanged body is a
  logged warning. The launch record replaces the settings-defaulted keys `PromptFileLoader`
  writes into a child's root today, so a resume after a settings change still runs with what
  it launched with.
- **Inheritance.** A child inherits the parent's _authored_ root (`authoredWorkingRoot`), not
  its settings-backfilled one, and takes settings defaults from its own launch. Launch,
  projection, preview and Test run layer the same root.
- **Runtime files.** The child writes only `run.json` (`stepRuntime[id]` + root runtime)
  from `WorkingFileManager.writeQueueState`; it never writes a definition. A shared
  **join-on-read** helper (`ChildRunStore`) presents `steps[i]._runtime` to the ~30 run-file
  readers (`RunViewPublisher`, `StepStatusDerivation`, `GlobalWorkflowStatusService`,
  `HistoryInspectionCommands`, …): each switches from a child path to the run address; their
  logic is unchanged. A child's timeline commits a definition snapshot only when its built
  definition changes (child-local `timelineRevision`).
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
  child changes later passes. Intended; it requires the live parent to adopt the disk
  `finalStep` definition on merge, and a `finalStep` child that appends to itself keeps those
  steps in every later pass. Because every attempt of a segment and every pass share one
  wrapper body, a step that any of those children ran counts as executed for an edit through
  any of them (appends stay allowed).
- **Parallel members** launch from the definition prepared at group preflight; once the group
  starts its members are started steps, so the preflight copy and the parent can't diverge.
- **Resume/continue** of a child rebuilds from the parent step's current definition and the
  launch record's inputs (inherited parent root, host vars, settings defaults), then continues
  as today (`executeContinuationAtRun`); the recorded parent revision bounds `$parent:` reads.
  A direct child continue takes the root lock through `RunTreeLockHost` (core, shared with the
  CLI) and is refused while the root executes; continuing the root while one is held is
  refused. `isRunInFlight`, undo's in-flight refusal and status (`ctrlyoke status`,
  `global_status`) count a lock's `executingChildren`. The definition write never goes
  through the live parent; only execution joins the live tree.
- **Inline inheritance vs file rules.** An inline child layers its parent's authored root; a
  file child keeps its own root (file rules, see "File children"). Both record their launch
  inputs the same way, and an attempt whose wrapper no longer matches what launched it
  (the step switched between inline and a file, or to another file) is an orphan, shown from
  its newest recorded definition snapshot.
- **Refused on any child.** Settings edits, "continue from step N" inside a child and Re-run of
  a child stay refused with `ChildRunDirectActionError`; an unreadable child refuses every
  action with the store's error. (Phase 4 also refused every action on a file child; phase 5 lifted
  that.)
- **Re-run** applies only to top-level runs. A child is re-run by re-running its parent;
  `seedNewRun`'s child refusal goes away because children are no longer lineages.

## File children

A file child's definition is read and validated once at launch and recorded on the parent run
step as **`resolvedWorkflow { definition, sourcePath, sourceHash, loadedAt }`**, a sibling of
`workflow` on the wrapper step wherever that step is (a root step, or a step inside an
ancestor's inline body or snapshot). There is one per wrapper per parent run, shared by its
attempts and `finalStep` passes (Q5), and one per parallel member by construction. Its
`definition` is the file in the inline-body queue shape plus `trustedExternalRoots`, with
stable inline ids at every depth; `sourcePath` is the path read and `sourceHash` the sha256 of
the bytes parsed. It is written by a root-only recorder (root descriptor, then root run file)
that may only add snapshots, and reused by every later launch of the wrapper in the run (D6, a
rewind, later passes): within a run the file is never re-read, and the dashboard shows when it
changed since. It is dropped only when the wrapper's `workflow` value changes, and stripped by
seeding. Design: `dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE5_DESIGN.md`.

- **Run-file only, anchored, never authored.** It's part of the run file's definition anchor
  (unlike `_runtime`, which anchors skip, so an external edit would go undetected and the next
  runtime flush could erase it). Save, Save As, **Extract to file…** and `seedNewRun` strip it,
  so it never reaches the user's workflow file and every new parent run reads the file again.
- **Same path as inline.** `SubWorkflowLauncher.startChild` launches both through
  `loadFromMemoryOrThrow`. The snapshot carries "file rules": the child keeps its own execution
  defaults, variables, trusted roots and file metadata (no inheritance), and resolves relative
  paths (scripts, `@` references, nested `workflow:` paths) against `sourcePath`'s directory.
  Group preflight reads and records every file member's snapshot in one root write; members
  launch from it whenever they are admitted (a file edited while a member waits is not
  re-read).
- **Follow-ups** in a file child edit the snapshot in that parent run. The file is never
  written, and they stay in that run: Re-run and New Run (Don't Start) read the file again. The
  parent step row shows the snapshot's step count.
- **Test run** works on file children: the target is the snapshot, built with file rules; a
  file step without a snapshot has none.
- A file child opens in definition mode once its wrapper has a snapshot and in run mode once it
  ran; a file step whose run has not read the file yet does not open.
- **Dry Run** never reads or expands a file child: it stays one **Runs** entry (it never did).
- Every child becomes joined; self-contained children written by phases 2–4 (development data)
  are unreadable children since phase 6.

## Test runs

Test runs test a definition, not a run, so they don't fit under a parent run. They stay hidden
lineages (`testRunLineages` / `testRunOf`) with their own full definition, unchanged by this
plan. The merged view's Run slot on any inline path, started or not, is the existing inline
Test run, and on a file path once its wrapper has a snapshot (built with file rules); the child-run test resolution added in `ab3c2bc3c` (`RESOLVE_CHILD_RUN_TEST`,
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
  up one level. An opened Test run is a separate lineage and keeps its `TestRunBreadcrumb`.
- **Child summary rows in the parent's output pane.** Today the parent's output shows only a
  one-line status message when a child settles (`SUB_WORKFLOW_SETTLED` rendered by
  `outputProjection.ts`). Replace it with a summary row per child attempt, placed where the
  workflow step's output belongs, modelled on `ParallelGroupHeaderRowView`:
  - the child's name, status icon, pass/member label, and `steps run / total`;
  - duration, tokens and cost for that attempt, including its descendants, as step headers
    show them;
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
  - from phase 4, a "+N follow-ups" note when steps were appended in the child after it
    settled: N = queue steps beyond the step count recorded in the parent's latest settlement
    of that attempt (`SubWorkflowOutput.stepCount`).

  The row is live while the child runs (its current step; see Decisions, round 10), from the child's
  own runtime, which the parent's view publisher can read directly because the child lives in
  the parent run's directory. Nested children appear only as a count on their parent's row;
  drill down to see them. A step that failed before a child existed keeps the failure message
  in the row.

- **Runs of this step** on a workflow step row (replacing **Open run →**): the step's child runs
  in this parent run (attempts, passes) and, below, for level-1 steps only, in the lineage's
  other runs, newest first, built by listing the parent lineage's runs (deeper positional
  segments are positions, not identities across runs). Selecting one opens the merged view at that
  address.
- **Attention badge** on the parent's dropdown row while any descendant needs input (an
  awaiting-input signal or a pending approval, not merely a running terminal; paused for
  usage; failed), since children no longer have rows.
- **Deleting a child run** (from the runs list) removes that attempt's directory only, after a
  confirmation, permanently (not trashed); the step's definition is untouched. The step shows
  the remaining attempts, or none.

## CLI and MCP

- `history list` drops child nesting (test lineages keep `--include-tests`). Done.
- `run --json` `subWorkflowRuns` entries become `{ child: <segment path>, attempt, status,
subWorkflowRuns? }` under the parent's `{workflowKey, runRef}`: a tree, so a CI script sees
  grandchildren without a second call. Done (round 5).
- MCP `read_output` / `workflow_status` select descendants by child path; "a parallel member
  can read only descendants of steps before its group or of its own step" becomes a path-prefix
  check. `workflow_status` reports running descendants nested under the parent
  (`childRun.activeChildren`).
- `GlobalWorkflowStatusService` stops listing children as lineages; it nests active
  descendants as `children` on the root row (MCP `global_status`, `ctrlyoke status`).

## Bundles, trash, retention

- Exporting a run includes its `children/`. Importing a bundle restores the tree; ancestry is
  the path, so nothing to strip.
- Trash and retention act on the run directory; a run with any live or paused descendant
  can't be trashed or pruned (one guard replacing `isNeededByResumableParent`,
  `assertNotIndexedChildLineage` and the lineage-tree cascade). Restore brings children back.
- A child with no `run.json` is never active (scanners read only `run.json`), so it never
  blocks trash or pruning; one whose `run.json` is unreadable but whose manifest is running or
  paused blocks only while the root run's runner lock is live (Decisions, round 27). Bundle
  export skips an unreadable child with a warning, and importing an older bundle's child
  `RUNTIME` entry drops that child with an import warning.
- `HistoryTrashTypes.parentWorkflowKey` and existing child lineages on disk: development data
  only (unreleased). Leave the field readable; no migration of old child lineages. They appear
  as ordinary lineages until deleted (see Decisions, round 6).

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
5. **File snapshots.** `resolvedWorkflow`, one launch path, Test run on file children; every
   child joined; self-contained children legacy display-only (deleted in phase 6).
6. **Docs and cleanup** (done, rounds 27–28). Delete the legacy self-contained display branch (`ChildRunStore`'s
   legacy read, `readOwnFileOr`/`readDisplayAfterJoinFailure`, `displayFilePathOf`, the child
   anchor arithmetic kept for it, and the allow-list in `ChildRunOwnFileGuard.test.ts`).
   `docs/workflows/sub-workflow-steps.md` (child history, viewing and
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
  parent's summary row shows "+N follow-ups". The note shows on a run-mode frame once the
  parent has moved past the wrapper step (it completed, or the parent records a later attempt
  or pass); never while the parent step still waits on the child, nor for a failed child the
  parent would re-enter on continue.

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

**Outcome (rounds 15–18):** the spike passed its gate; the fallback below was not taken. Stable
ids landed first, and a derived legacy copy was kept until the gate and removed in the flip
(`4a7abc154`).

**If that round fails,** fall back to keeping the child's own definition copy (phase 2's layout
made permanent) plus a write-back of child definition changes into the launching parent run.
The probe above shows the write-back half is safe. Phases 1–3 and 5 stand either way.

## Progress

### Done

- **Pre-work (before the orchestrated rounds):** plan (`aacdb737b`, `3e07d690f`) and the phase 4
  probe tests (`da791e32c`). Baseline `npm test` green on 2026-12-02.
- **Round 1 (reviewed 2026-12-02):**
  - `48aacb096`: pure child-run address layer. `ChildRunPath`/`ChildRunAddress`/selector types
    (`SubWorkflowTypes.ts`), `CHILD_RUN_LAYOUT`, `src/utils/ChildRunAddress.ts` (segment and
    `--child` selector format/parse, inline-path conversion), `SafePathSegment.ts` (extracted
    from `WorkflowPaths`), nested `WorkflowPaths` builders, `parseRunTreeArtifactPath`,
    `parseTreeWorkingFileAddressFromPath`, `listChildRunDirs`, `childDefinitionAnchorLayout`.
    Only tests call them. Review fix: the `CHILD_RUN_LAYOUT` constant had been inserted
    between `STEP_KEY_FORMAT` and its doc comment.
  - `8a20a1960`: the phase 2 design note (companion, see top). Its §0 lists fixes to the round 1
    helpers; they are scheduled in round 2 step 1.
- **Round 2 (reviewed 2026-12-02): dormant foundations** (design note §8 steps 1–3). Nothing
  in production writes under `children/` yet.
  - `f72b79152`: `RunAddress` (`WorkflowRunAddress.child?: undefined`, `ChildRunAddress.child`,
    `isChildRunAddress`), the `runAddress*` path helpers, `parseRunAddressFromWorkingFile`
    (containment-checked), `parentAddressOf`, `parentLinkOf`; tree-aware definition anchors,
    anchor-subtree removal at trash expiry, `anchorUnrecordedHistory` recursion; the §0 fixes.
  - `7f0141fed`: tree runner lock. `executingChildren`, `register`/`unregisterExecutingChild`,
    `lockCovers` at the §4 sites, `RunnerLockCoordinator.getTreeLease` and member mode,
    stale-reclaim and startup-recovery child sweeps (`recoverInterruptedRunAt`), stop-request
    `target` routed to an optional `stopChild` port. No production caller enters member mode.
  - `a0d553eb4`: history search recursion (worker, document builder, index service, legacy
    search, deep scanner), child-path results, `INDEX_SCHEMA_VERSION` 3.
  - `d04111a04`: `contributionFromRunTree` (lifetime usage and workspace stats fold children
    into the root run), `findActiveDescendant` (`ActiveDescendantScanner.ts`) guarding
    retention and trash (`ActiveDescendantDeleteError`; clear-all skips), and the prior-context
    child scan.
  - `b0b1c9f05` (review fixes): `RunLifecycleService.moveEmptiedLineage` also keeps a lineage
    on `ActiveDescendantDeleteError` (it used to fail the whole delete), with a test; a failed
    child walk in stale reclaim no longer loses the root's recovery report.
  - Carried into later steps from the review: search results carry `childPath` but the
    dashboard opens the parent run and the CLI prints a `child <selector>` line with no
    matching flag (3c, 3d); `executingChildren` register/unregister throw on one malformed
    entry, and `stopChild` must become required once `WorkflowInstance` implements it (5a);
    `ExternalExecutionResolver`'s "active persisted state" still reads the root run file (5a).

- **Round 3 (reviewed 2026-12-02): consumer plumbing on old storage** (§8 step 4). Two of the
  four steps were partial; their remainder is round 4's first steps.
  - `89613dfdb` (3a, partial): `childRunAddressOf` (now in `src/utils/ChildRunIdentity.ts`),
    `ChildRunRecord` and `_runtime.childRun`/`childRunsByPass` in the schema (additive),
    settlement `child` as a `ChildRunPathEntry` with `segment#attempt` keys, `RunAddress`
    manifest readers in `OutputHistoryManager`, `WorkflowInstance.getRunAddress`
    (`QueueState.childRun`), `findInstanceForRunAddress`, `isRunInFlight` on `RunAddress`.
    **Not done:** `RunOutputResolver`, `HarnessIntegration` `child=` metadata,
    `OutputHistoryTimelineAdapter`, the skill and `sub-workflow-steps.md`, and the
    synthetic-tree/registry tests.
  - `9383b61df` (3b): MCP attached run tree-aware (`requireRunAddress`/`resolveRun` return
    `RunAddress`), `run.child` on `read_output`/`workflow_status`, latest-attempt resolution
    (`listChildAttempts`, `childAddressOf`, `isSameRunAddress` in `WorkflowPaths`), path-prefix
    descendant and lane check, `childRun.child` in `workflow_status`; `RunContinuationService`
    statics take `RunAddress`, child mutations use the child's run file under the root
    descriptor lock; `ChildRunDirectActionError` and the vouched-address guard
    (`ChildRunDirectAction.ts`).
  - `ba824bbdb` (3c, partial): `history show/steps --child` (read-only), search results print a
    copyable `--workflow/--run/--child` form. **Not done:** the `run --json`
    `subWorkflowRuns` tree, the refusal for mutating commands given `--child`, `docs/cli/ci.md`,
    synthetic-tree CLI tests.
  - `9e712c8d9` (3d): interim read-only child view: RUN address `child`, `RunViewPublisher`
    child reads, `child-run-view:<addr>` placeholder binding, read-only header, refusal at
    handler/router/orchestrator, Open run → and inline links from `childRunAddressOf`,
    address-built `ChildRunBreadcrumb` (`childCrumbs` on `RUN_VIEW_LOADED`), merge helpers keyed
    by `child`, search hits with `childPath` open the child. Selector code moved to the
    Node-free `ChildRunSelector.ts`/`ChildRunIdentity.ts`. Limits: INLINE projection resolves
    relocated children at level 1 only (phase 3 replaces it).
  - `7dbc8f5ad` (review fixes): `findInstanceForRunAddress` compares whole addresses
    (`isSameRunAddress`); a root run's pending rewind no longer counts as a child address's own
    (`RunContinuationService`); a client RUN address with `child: null` parses as top-level;
    `childRunsByPass` keys constrained to pass numbers. Filed
    `dev/bugs/backlog/parallel-workflow-lane-hangs-in-parent-prior-context.md` (one 30 s timeout
    in `npm test`, passes alone; predates round 3).
  - Carried into round 4 from the review:
    - **Segments at levels below 1.** `childRunAddressOf`, `runtimeChildKey`, `linksChild` and
      `parentLinkOf` build or compare segments from the raw `_runtime.stepId`. That is wrong
      below level 1 (positional ids) and with short level-1 segments, so it goes to 4a.
    - **Loose run parameters (4d).** `PromptQueue.claimStepAtRun`,
      `WorkingFileManager` (~:1835), `RunLifecycleService` (~:788) and `WorkflowOrchestrator`
      (~:2761) take a bare `{workflowKey, runRef}` that a `ChildRunAddress` satisfies
      structurally, so a relocated child's claim would write the root run file. Type them
      `WorkflowRunAddress` or pass `getRunAddress()`.
    - **Vouching guard (4e).** A vouched address also passes edit/remove/reorder, and the
      extension host's own child execution can't vouch. Replace the `WeakSet` token with an
      explicit origin, and document the allowed actions.
    - **Router gate (4e).** `isChildRunViewAllowedRequest` refuses reads (workspace snapshot
      content, show/export output, worktree diff, content preview) and live controls (headless
      approval, steer, interrupt) in a child view. Use a child-view allowlist instead.
    - **CLI child output (4c).** `history show --child --json` records and notices lack
      `child`. Step counts, `hasFinalStep` and error text use the root's. `resolveCliChildRun`
      duplicates the MCP latest-attempt walk, so make one shared resolver in `WorkflowPaths`.
    - **MCP responses (4b).** The coordination participant address and the append/edit/remove
      response bodies drop `child`.
    - **finalStep inline links (4b).** `InlineProjectionService.childRunOf` passes no pass, so a
      relocated finalStep child gets the legacy link.
    - **DRY (spread across steps).** Two `childPathKey`, two `positiveInteger`, three
      view→`RunAddress` conversions, three child-path comparisons, the re-export shim in
      `SubWorkflowSettlements.ts`, and `hasSubWorkflowSettlement`'s union parameter.

- **Round 4 (reviewed 2026-12-03): relocation.** Children now run under the parent run.
  `npm test` green (extension 10074, ui 5527).
  - `8cc91fb86` (4a): short level-1 segments, `childRunSegmentOfStep`-style helper,
    `stepMatchesChildSegment`, `resolveChildSegmentStep` + `ChildRunSegmentCollisionError`;
    builders/comparators converted; `positiveInteger`/`childPathKey` single-sourced.
  - `579ab1bae` (4b): `RunOutputResolver` resolves children from settlement `child`;
    `child=` metadata and `read_output` hints; history entries carry `childRun`; MCP bodies
    and the coordination participant `address` carry `child`; finalStep inline links pass
    the pass; skill and `sub-workflow-steps.md`; `tracedAwait` (`src/utils/TracedAwait.ts`,
    debug-only) around `$parent:` resolution and lane settlement. The lane-hang bug is still
    unreproduced and stays open.
  - `efbf03279` (4c): `WorkflowPaths.resolveChildRunSelector` shared by CLI and MCP;
    `history show --child` JSON carries `child` and child counts; mutating CLI commands
    given `--child` refused (usage exit code); docs.
  - `ea3ba3e61` (4d): children published via `children/<segment>/.staging-<token>` →
    `<attempt>`; `_runtime.childRun`/`childRunsByPass`; settlement `child`; D6 by record and
    path; child `QueueState` key/ref undefined; top-level-only mutation entry points typed
    `WorkflowRunAddress`, `requireTopLevelRunView` on dashboard mutations; startup refusal
    of a direct child re-run. Brought forward from round 5: `$parent:` parent from the path,
    `readRunLaunch` by address, `WorkflowPaths.runExecutionIdentity` (lease and managed
    worktree identity, `<rootRunRef>-c<hash12>`). `run --json` `subWorkflowRuns` reshaped to
    a **flat** list of `{stepId|pass, child, attempt, status, worktree?}` (not yet the tree).
  - `181d19ee4` (4e): tree lease through `SubWorkflowLaunchRequest`, `joinTree` member mode,
    `stopChild` required and implemented, malformed `executingChildren` entries tolerated,
    `ExternalExecutionResolver` reads the executing child; children emit no
    `WORKFLOW_ADDED`/summary, `WorkflowSummary.descendantAttention` folded onto the root
    (not rendered yet); `OwnChildRunAddress` with `origin` replaces the `WeakSet`
    (`ownExecutionOf`); child-view router allowlist (`isBoundToLiveChildRun`).
  - `229420ad0` (review cleanups): dead `isSameSubWorkflowParentLink` removed, a misplaced
    doc comment in `WorkingFileManager`.
  - Carried into round 5 from the review (verified by reading the code):
    - **Coordination for children is broken.** `WorkflowInstance.getCoordinationAddress`
      returns `undefined` when `state.workflowKey/runRef` are unset, which is now every
      child, so a child never closes its participants or releases its group claims;
      `ExecutionRootCoordination.hasRunAddress` ignores `child`, so once children do get an
      address, closing a child's participants would close the root's.
    - **Targeted stop lost during launch.** `RunnerLockCoordinator.pollStopRequest` deletes
      the request after `stopChild` even when nothing matched; the control relay latches a
      plain stop but not a targeted one, so a stop aimed at a child still loading is dropped.
    - **Origin is forgeable and inherited.** `isOwnExecution` checks an enumerable string
      field, so any `JSON.parse`d object passes, and `childRunAddressOf`'s spread carries it
      onto derived grandchild addresses. Not reachable today; brand it non-forgeably.
      `CHILD_RUN_ACTION_ORIGINS`/`RUN_CONTINUATION_ACTIONS` live outside the constants files.
    - **`executingChildren` leaks** when a paused child is disposed or released without
      `releaseRunnerLock` (`WorkflowInstanceRegistry.releaseLauncherOwnedInstance`, paused
      worktree reservation, named-worktree retention) and when unregister fails after the
      owner token was cleared; `RunnerLockCoordinator.membership` is never cleared; a
      non-array `executingChildren` still throws; `safeChildPathKey` duplicates `lockCovers`'
      try/catch.
    - **`resume()` bypass.** A child whose launch context is missing or unverified, or an
      IDLE child with `currentIndex > 0`, resumes in place without the
      `ChildRunDirectActionError` refusal.
    - **Segments.** `stepMatchesChildSegment` throws for an unformattable stepId (should
      return false); the collision check never runs at launch (`childLaunchTargetOf`), and
      readers throw instead of degrading (`RunViewPublisher` crumbs, `history steps`).
      `childRunSelectorToInlinePath` puts the 12-hex segment into an `inlinePath` that
      compares full stepIds (no production caller yet; phase 3 must resolve it against the
      definition).
    - **Attempt numbers can be reused** after the highest attempt dir is deleted, and the
      parent's old `segment#attempt` settlement then hides the new attempt's settlement.
    - **DRY**: `describeChild`/`describeRunAddress`, `recordedChildIdentity` vs
      `childRunAddressOf`, `PromptQueue` hand-rolled `parseRunAddressFromWorkingFile`,
      `relativeChildEntry` vs `parentAddressOf`; casts `as ChildRunAddress`/`as RunAddress`.
    - **Tests missing** for `promoteChildRun` (retry, racing publishes, staging cleanup on a
      failed launch, corrupt root manifest), `runExecutionIdentity`, `queueRunAddress`; the
      worktree/lease direct-continue coverage 4d deleted has not been rebuilt on
      parent-driven continuation.
    - `docs/cli/ci.md` says nested descendants appear under their parent; the code is flat.
    - Phase 3: `descendantAttention` refreshes only on queue-state changes, counts any
      running PTY as "waiting on terminal", and drops "failed" when the child is retired.
      The child view's `SHOW_OUTPUT`/`EXPORT_OUTPUT`/`VIEW_WORKTREE_DIFF` act on the bound
      instance, so an unbound child view shows the root's.

- **Round 5 (reviewed 2026-12-03).** Three of five steps landed; 5b was partial and 5d made no
  commit (the codex step judged the scope too large and reverted). `npm test`: one failure, the
  known lane-hang timeout ("a parallel member reads only the steps before its group"), this time
  with `tracedAwait` output; the log is saved at `/tmp/lane-hang-npm-test-2026-12-03.log`.
  - `4963d5656` (5a): child coordination address from `getRunAddress()` with `child`,
    `hasRunAddress` compares `child`; `stopChild` latches on a launching step's relay and
    reports whether it matched; own-execution origin is a module-private `WeakSet`;
    `executingChildren` unregistered on pause/retain/dispose, retryable, non-array tolerated;
    `resume()` refuses a relocated child in place; casts removed.
  - `419efc79a` (5b, partial): `stepMatchesChildSegment` returns false for unformattable ids;
    `RunViewPublisher` crumbs and `history steps` degrade on a segment collision;
    `childRunSelectorToInlinePath` deleted (no caller; phase 3 resolves against the
    definition); EPERM retried only inside `renameWithTransientRetry`. **Not done:** launch-time
    collision refusal, attempt numbers never reused, the DRY items, publish and
    `runExecutionIdentity` tests.
  - `bd72e7194` (5c): managed worktree records carry `childPath` (exact match); a child's
    finalize re-feeds its root with tree totals (`RunTreeManifests`, `WorkflowTokenTotalsReducer`);
    `run --json` `subWorkflowRuns` is a tree; worktree-isolated child reattached by parent
    continuation is covered; `ci.md`/`ctrlyoke.md`.
  - `e21a3ae9c` (5e): bundles export and import `children/` (segments and attempts validated,
    parents before children, `.staging-*` never exported, rollback by discarding the published
    lineage); trash/restore/purge/retention tree tests (`src/test/helpers/childRunTree.ts`);
    child-run Test slot and Started by deleted.
  - Review fix (this pass): a doc comment in `WorktreeManager` had been split from its function.
  - Carried into round 6 from the review:
    - **Bundle export of a damaged tree.** `RunBundleExporter.writeChildRuns` skips a child
      without a run file or manifest but still exports its descendants, so the import refuses
      the whole bundle ("before its parent"). Skip the subtree and record a manifest warning.
      Missing tests: a corrupt middle child; segments with `/`, `#`, absolute paths; string or
      fractional attempts; a child with a newer `schemaVersion`; anchors removed on rollback;
      child file contents after a round trip. Consider an aggregate child count/event cap.
      `normalizeChildRunFile`/`settleChildRunFile` use `as unknown as WorkingFile`.
    - **Bundle import is published before its children are written.** A crash mid-import
      leaves a partial tree. Write the children into the staging run dir before publishing.
    - **Stale targeted stop.** `WorkflowInstance.stopChild`'s launching branch matches only
      the segment; a stop naming an already-recorded attempt must not latch on the next
      launch of that step.
    - `WorkflowInstance` dispose unregisters membership fire-and-forget (not retried; the
      entry lasts until the root lock goes stale). Acceptable; noted.
    - `resolveCliSubWorkflowLevels` reads every child's run file even without workflow steps
      (nit).

- **Round 6 (reviewed 2026-12-03): phase 2 finished** apart from the leftovers listed below.
  `npm test` green (extension 10060, ui 5513).
  - `740eb6400` (6a): launch-time segment-collision refusal (in `SubWorkflowStepRunner` via
    `childLaunchTargetOf(parent, steps)`); attempts never reused (`1 + max(disk, _runtime
records, settlement events)` under the segment lock); stale targeted stop ignored for a
    recorded attempt; a fresh parent re-run clears the previous run's `finalStep` runtime;
    DRY (one address formatter, `recordedChildIdentity` via `ChildRunIdentity`,
    `PromptQueue` via `parseRunAddressFromWorkingFile`, `relativeChildEntry` via
    `parentAddressOf`); publish, corrupt-manifest, concurrency and `runExecutionIdentity` tests.
  - `51fb4c017` (6b): lineage machinery for children deleted (child index,
    `resolveChildLineage`, `isIndexedChildLineage`, ancestry and `RunSummary.parentRun`/
    `ancestorRuns`, `resolveParentRun`, retention child exception, `ChildLineageDeleteError`,
    direct child restore, `parentRun` parameters of promote/initialize/materialize/import,
    `readChildLineages`, `ChildLineageLifecycle.test.ts`); Test-run remainder renamed
    `HiddenLineage…`/`TestLineageLaunch`; `isTestLineage` reads only the root's `testRunOf`.
  - `ef4e00296` (6c): `childWorkflowKey`/`childRunRef` gone from code, schema (no bump,
    unreleased) and docs; `run --json` `subWorkflowRuns` identity is `{child, attempt}` only.
    Old run files carrying the fields still parse (`promptFileParser.test.ts`). Step cards no
    longer show live state for a running child (the branch was already dead since 4e);
    phase 3's summary rows replace it.
  - `e52da9edd` (6d): damaged child subtrees skipped on export with an optional manifest
    `warnings` entry (additive); children written into the staging run dir before publish;
    aggregate child and event caps; typed child run-file path.
  - `96db7ffd9` (6e): lane hang still unproven; `tracedAwait` now warns after 10 s at any log
    level and the whole prior-context resolve is traced. Bug stays open.
  - Review fix: Prettier formatting in `RunnerLockCoordinator.ts`.
  - Carried into round 7 (verified by reading the code):
    - **Stop dropped on resume.** `WorkflowInstance.stopChild`'s stale-attempt check
      (`recorded.attempt >= head.attempt`, ~:6768) also skips the latch while the recorded
      attempt is being _resumed_ (`resumeChildRun`), so a stop naming that attempt during load
      is ignored.
    - **Timeline scan per launch.** Attempt allocation (`WorkingFileManager` ~:1480) parses the
      whole parent `events.jsonl` under the segment lock on every launch (O(n²) over a loop,
      and one malformed line fails every launch). Prefilter on the event type string and
      tolerate bad lines.
    - Collision refusal only in `SubWorkflowStepRunner`; the error names the segment but not
      the colliding steps; no test that the step fails with nothing published; no tests for the
      `final-<pass>` branch of attempt allocation or a `_runtime.childRun`-only record; the 6a
      settlement-recording regression (`hasSubWorkflowSettlement` after attempt reuse) untested.
    - `PromptQueue.restoreFromWorkingFile`'s new workspace-root parameter is optional; without
      it a child silently takes the root's identity. Make it required. Inline
      `as import(...).ChildRunAddress` cast in `relativeChildEntry`.
    - **Legacy manifest `parentRun` readers** remain: `mcp-server.ts` (~:3091),
      `AddressedPriorContextResolver` (~:239), `RunLaunchContextReader` (`readRunChildLaunch`,
      now test-only), `WorkflowInstance` `options.parentRun`/`loadedParentRun`. Children no
      longer write a manifest `parentRun`; delete what only served child lineages.
    - `buildPriorContextXmlFromItems` throws "Invalid child run selector" on a persisted
      settlement with a malformed `child.segment`; degrade like the resolver.
    - Bundles: a corrupt child `manifest.json` aborts the whole export and a missing child
      `events.jsonl` exports a bundle the importer refuses (skip the subtree with a warning
      instead); a failure after the publish rename (e.g. search-index refresh) leaves the run
      published with no cleanup (acceptable if the run is complete; make sure it is);
      missing tests: anchors gone after rollback, round-trip contents (child run file,
      manifest, live-usage, events' `workingDirectory` rewrite).

- **Round 7 (reviewed 2026-12-03): phase 2 leftovers, dropdown removal, phase 3 design.**
  `npm test` green (extension 10057, ui 5502).
  - `10a9d543d` (7a, partial): attempt allocation prefilters the parent timeline on the
    settled event type and skips malformed lines; `_runtime`-only and `final-<pass>`
    allocation tests; the collision error names the colliding step ids; restoring a child
    without a workspace root throws; `relativeChildEntry` uses `isChildRunAddress`; a
    malformed persisted `child.segment` renders `<childRunUnavailable>` instead of throwing.
    **Not done:** stop dropped on resume, the settlement-after-deleting-the-newest-attempt
    test, the collision step-failure/nothing-published test (round 8, 8a).
  - `5cfd20281` (7b): legacy manifest `parentRun` readers deleted (`mcp-server.ts` walk,
    `AddressedPriorContextResolver` branch, `readRunChildLaunch`, `WorkflowInstance`
    `loadedParentRun`); old manifests with `parentRun` still load. Bundle export skips a
    child subtree with a corrupt manifest or missing/unreadable `events.jsonl` (warning);
    rollback, round-trip and no-`warnings` tests; post-publish failure documented as safe.
    Also fixed `PromptEditorSupportService.buildPriorContextContent` previewing a relocated
    child against its root (CHANGELOG Fixed). The remaining `parentRun` names are the launch
    request's `SubWorkflowParentLink`, not persisted.
  - `4b5297fb1` (7c): dropdown child tree deleted (`ChildLineageDisclosure`,
    `WorkflowSwitcher` tree, `RecentWorkflowTree.ts`, `parentLineage` in webview types/store,
    `isSubWorkflowLineage`, child-only menu exclusions); `docs/guide/dashboard.md`.
  - `49204ce3f` (7d): phase 3 design note (companion, see top). Its amendments are applied
    to this spec; its open questions are decided below.
  - Review fix (this pass): stale `parentRun` wording in the
    `PARENT_OUTPUT_UNAVAILABLE_MESSAGE` comment.
  - Carried into round 8: `WorkflowInstance.stopChild` (~:6578) still skips latching a stop
    that names the attempt being resumed (`recorded.attempt >= head.attempt`), and has an
    inline `import(...)` cast; `find-dead-methods` lists 33 zero-reference methods, none in
    round 7 code (phase 6 pass).

- **Round 8 (reviewed 2026-12-03): the merged view.** Four of six steps landed; 8a and 8f
  (both codex) made no commit and bailed without changing anything. `npm test` green
  (extension 10066, ui 5515).
  - `f585dd110` (8b): INLINE `levels` (compare/print/parse normalised through
    `childRunLevelsKey`, DRAFT base refused, route `levels=`), `childSegmentOfInlineSegment`/
    `inlineSegmentOfChildSegment`, `InlineChildRunResolver` (`resolve`, `inlineAddressOf`),
    `INLINE_CHILD_RUN_NOTICES`; `inlinePathToChildRunSelector` deleted.
  - `fde174064` (8c): frame `mode`/`levels`/`runAddress`, `OPEN_INLINE_ADDRESS`,
    `RUN_VIEW_LOADED` under a run-mode INLINE address, `bindClientToShownRun`, router
    `topFrameMode` + `isInlineRunViewAllowedRequest` (live controls only when bound to the live
    child), file-step segments in run mode only, cross-process watch of the shown child.
    `SHOW_OUTPUT`/`EXPORT_OUTPUT`/`VIEW_WORKTREE_DIFF` are payload-only (verified), so they
    needed no change; the snapshot-content read was the child-reads-root bug and is fixed.
  - `f702dcd4d` (8d): webview merged view, `isRunShown`, one `InlineProjectionBreadcrumb`
    (host `baseLabel`, pass labels, ` #attempt`, picker, Back), disabled composer, links via
    `OPEN_INLINE_ADDRESS`; docs.
  - `9a7001c18` (8e): interim RUN `child` view deleted (`childCrumbs`, `ChildRunBreadcrumb`,
    `useDisplayedChildRun`, `childRunLink`, `requireTopLevelRunView`, `unavailableRunKeys`,
    the "Open the child run" links); search hits open via `OPEN_INLINE_ADDRESS { child }`.
    `OpenChildRunButton` kept for round 9 on plain `StepChildRun` data.
  - Carried into round 9 (verified by reading the code):
    - **Run-mode step list is dead to clicks.** `WorkflowStepsPanel.tsx` (~:1819) puts
      `pointer-events-none opacity-60` on the list whenever `isLineageReadOnly`, which
      `applyReadOnly` always sets in run mode: **Open run →** on a grandchild, selecting a step
      for the read-only editor and wheel scrolling are all blocked.
    - **Stale `RUN_VIEW_LOADED`.** `inboundMessageRouter.ts` (~:2735) applies an INLINE
      snapshot without checking it matches the top frame; a republish built before Back can
      paint a child over the base.
    - **No Stop for a live child** in the dashboard (header Stop acts on the Test-run lineage
      only), though §2.4 and `sub-workflow-steps.md` promise one.
    - **Display sites missing run mode:** run summary banner (`OutputSection` ~:249/:276),
      history search scope (`HistorySearchDrawer` ~:704), `useAttachmentTokenCount` parent
      prior context (~:238).
    - **Prior-context preview in run mode** returns the "no executed run output" note
      (`PromptEditorSupportService.buildPriorContextContent` short-circuits on
      `viewsInlineProjection`).
    - **Host lifecycle:** the shown-child watch debounce is trailing-only (a streaming
      cross-process child never refreshes); `RunViewPublisher.childViewClients`/`shownRuns`
      are not released on `unregisterClient` or `leaveForSwitch`, and the switch leaves the
      watcher; the watch callback evaluates `requireViewSink` synchronously in a timer (an
      uncaught throw if the sink is gone).
    - **Resolver:** an explicit `final-N` pass whose record a rewind cleared resolves to no run,
      while an explicit attempt on a queue step resolves; make explicit selections resolve
      from disk in both cases (Q1's default-from-record still applies when nothing is
      selected).
    - **DRY/nits:** `"kind" in target` dispatch in `bindClientToShownRun`; hand-rolled
      `pass#attempt` join in `parseClientViewAddress`; inline `import(...)` types; the
      `InlineViewAddress` alias declared three times and a literal `{ kind: "inline" }`.
    - **Docs stale or ahead of code:** `dashboard.md` (Test run and read-only editor in run
      mode), `sub-workflow-steps.md` (~:21-25 "Run deleted"/run panel, ~:510, ~:692, ~:760,
      ~:781 Test run on a started step, ~:783 Stop, ~:813 dropdown row).
    - `InlineWorkflowSummaryCard` shows nothing for a started step; add a "View run" link
      (`OPEN_INLINE_ADDRESS { child }`) so the card is a way in too.

- **Round 9 (reviewed 2026-12-03): round 8 leftovers, Edit in a new run, row data.** All five
  steps landed. `npm test` green (extension 10092, ui 5535).
  - `8fcf8b609` (9a): `stopChild` latches a stop naming the recorded attempt (stale only when
    `head.attempt < recorded.attempt`); the deleted-newest-attempt → attempt 2 settlement test
    and the 12-hex collision step-failure test.
  - `1df410fbb` (9b): shown-child watch max-wait (1 s), publisher state released on
    disconnect/switch, sink lookup inside the promise chain, explicit `final-N` selections
    resolve from disk after a rewind, run-mode prior-context preview reads the shown child,
    DRY (`InlineViewAddress` once, `formatChildRunLevel`, `bindClientToShownRun` takes a
    `ChildRunAddress`).
  - `29612fed7` (9c): run-mode step list interactive, stale INLINE `RUN_VIEW_LOADED` dropped,
    run-mode banner/search scope/token count via `isRunShown` (`shownRunSummary`),
    `STOP_CHILD_RUN` (live-bound frames only; Pause/Resume disabled for a live child),
    summary card **View run →**, docs.
  - `c265c6197` (9d): `EDIT_INLINE_IN_NEW_RUN` (`InlineEditInNewRun.ts`, reuse rule of note
    §2.6, `fileChild?` on frames), started-wrapper Test-run refusals removed (Test run also
    enabled while a run-mode child runs live), buttons, docs.
  - `32cbf97dc` (9e): `SubWorkflowOutput.summaryLine`, `ChildRunRowReader`,
    `RUN_VIEW_LOADED.childRunRows`, throttled `CHILD_RUN_ROWS_UPDATED`, row watch.
  - Review fix (this pass): the missing CHANGELOG **Changed** line for 9d.
  - Carried into round 10 (verified by reading the code):
    - **Host view lifecycle (9b regressions).** `WorkflowOrchestrator.loadRunViewForClient`
      (~:4164) calls `runViewPublisher.forgetClient` _before_ `loadRunViewForClient`, so
      `bindClientToAddressedLineage` no longer sees the child view being left: leaving a
      placeholder-bound child for another run skips the root's terminal replay and
      `activeStepIndices` (the `leavingChildRun` flag only restores the announce).
      `InlineProjectionService.leaveForSwitch` (~:769) now calls `port.leaveRunMode`, which
      rebinds and replays the base (or loads a fresh instance) just before switching away,
      contrary to its own doc. A `publishRunModeView` already awaiting when the client
      disconnects re-adds `shownRuns` and a watcher that never goes away.
      `InlineChildRunResolver` (~:137) with an explicit `{pass}` whose recorded attempt was
      deleted silently falls back to an older attempt instead of `RUN_DELETED`.
    - **Dashboard (9c/9d bugs).** Nothing in the webview handles `SELECT_PROMPT_FOR_EDIT`, so
      Edit in a new run on a file child opens with no step selected (the docs promise
      selection). `REQUEST_ATTACHMENT_TOKEN_COUNTS` is `SERVED` and not in
      `CHILD_RUN_VIEW_RECORD_READ_TYPES`, so a run-mode frame's token count is refused with a
      toast (the CHANGELOG claims it works). `OutputSection` (~:287) treats a finished child
      as live whenever `liveWorkflowSummary` exists (stale `activeWorkflowId`), showing the
      parent's banner. Missing tests: `stopShownChildRun` refusals and the `stopChild` path,
      `useEditInNewRun` visibility, the run-mode banner. DRY: the hand-copied executing error
      in `InlineEditInNewRun.ts:39`, `topInlineFrame(s)` repeated.
    - **Row data (9e).** `RunViewPublisher` watches every shown run's manifest, timeline and run
      file even with no `children/`, and each change reads the whole parent `events.jsonl`
      (`ChildRunRowReader.readSettlements`, `fs.readFile`) — an OOM risk on long runs; it
      should stream (`RunMetadataScanner.findSubWorkflowSettlements`, `settlementChildKey`)
      and return early without `children/`. A running child's stamp includes its growing
      `events.jsonl`, so its change count re-streams the whole timeline every publish.
      `SubWorkflowStepRunner.readChildSummaryLine` reads the whole child timeline into memory.
      Rows lack the live activity line, `currentStep` only while `RUNNING`, rows newest-first
      in `readdir` order, no truncation flag, fallback `summaryLine` keeps newlines. Missing
      tests: `summaryLine` at settlement, a completed row, attempt order, trailing throttle,
      `RUN_VIEW_LOADED.childRunRows`, teardown. Nit: `childProgress` sits between another
      member and its JSDoc in `WorkflowInstanceRegistry.ts` (~:154).
    - Nits: `PromptEditorSupportService.test.ts` inline `import(...)` types and `as unknown
as` casts; `raw as ChildRunLevelSelection[]` in `WorkflowViewAddress.ts`; unused `_send`
      on `bindClientToShownRun`; a `WorkflowOrchestrator.test.ts` mock that no longer proves
      the pin is dropped; `levelOneWrapper` with no production caller.

- **Round 10 (reviewed 2026-12-03): round 9 fixes, rows on screen, CLI/MCP.** All five steps
  landed; 10c was partial on tests. `npm test` green (extension 10098, ui 5568).
  - `b1d3df7b4` (10a): leaving a child view no longer forgets the client before the load
    (terminal replay and `activeStepIndices` restored, `leavingChildRun` gone,
    `assertAddressAvailable` before clearing frames); `leaveForSwitch` uses a new
    `forgetRunMode` port (no rebind); per-client token on `loadShownRunViewForClient`;
    explicit `{pass}` with a deleted recorded attempt → `RUN_DELETED`; the round 9 nits.
  - `49288511e` (10b): webview handles `SELECT_PROMPT_FOR_EDIT`; run-mode
    `REQUEST_ATTACHMENT_TOKEN_COUNTS` admitted (host already read the shown child); banner
    uses `shownRunBoundLive`; `PREPARE_NEW_RUN_EXECUTING_ERROR`; `topInlineFrame(s)`;
    `useEditInNewRun` tests. The `stopShownChildRun` tests already existed.
  - `4ba6e6752` (10c, partial tests): no row read or watch without `children/`; streamed
    settlements; incremental per-file change counts; streamed `readChildSummaryLine` with a
    one-line ≤200-char fallback; `currentStep` for any non-terminal child; rows sorted step →
    pass → attempt; `attemptsTruncated`; row timers/watches released; `shownRunOfClient`.
  - `5747a58a8` (10d): `uiStore.childRunRows`, `SUB_WORKFLOW_CHILD` row kind,
    `ChildRunRowView` (**Open →**, nested count, worktree/merge parts shared with the status
    row via `getSubWorkflowWorktreeParts`), placement incl. finalStep passes and parallel
    members, inert placeholder message so a running child's section opens; docs, CHANGELOG.
  - `66374fad6` (10e): `listActiveDescendants`, `GlobalWorkflowStatusRow.children`,
    `ctrlyoke status` nesting, `McpLiveChildRun.activeChildren`; docs, CHANGELOG.
  - Review fix (this pass): `11525bcd5` reattached a JSDoc that 10b split from its constant.
  - Carried into round 11 (verified by reading the code):
    - **Row reader (10c).** `ChildRunRowReader.readSettlements` re-streams the whole parent
      `events.jsonl` from byte 0 whenever its `mtime:size` stamp changes, which for a running
      parent is every publish; make it incremental like `readChanges` (offset, restart on
      shrink). `readChanges` concatenates a `Buffer` per 64 KB chunk (quadratic on a long
      line) and decodes every line before filtering; keep chunk arrays and prefilter with
      `Buffer.includes`. `settlementChildKey({ child: … })!` non-null assertion.
      `readChildSummaryLine` still parses every CLI-output line from the start.
      Tests missing: sort order, truncation, the incremental offset (append, shrink, partial
      last line), undo/redo counts, malformed lines, `currentStep` for PAUSED, `summaryLine`
      extraction and fallback in `SubWorkflowStepRunner`.
    - **Publisher lifecycle (10a/10c).** `RunViewPublisher.dropClientPin` (~:400) calls
      `childRunRowReader.clear()`, wiping every client's caches when one client navigates;
      `dispose` clears twice. Cross-process first-child discovery doesn't work: with no
      `children/` only the parent run file is watched, which is written when the wrapper step
      starts (before the child exists), so rows appear only when it ends.
      `loadRunViewForClient`/`deliverRunView` has no alive check, so a load racing a
      disconnect re-pins and calls `watchChildRows` for a forgotten client. In
      `WorkflowOrchestrator.loadRunViewForClient` an in-flight `publishRunModeView` that lands
      between `unwatchShownChildRun` and `releaseShownRun` installs a watcher nothing removes.
      `bindClientToShownRun` binds before the token check, so a voided load leaves the bind.
      Tests missing: `RUN_VIEW_LOADED.childRunRows`, release on forget/dispose, cross-process
      discovery, `ExternalRunWatchCoordinator` generation supersede. Nit: the
      `refreshInlineProjections` comment in `WorkflowInstanceRegistry.ts` now sits above the
      wrong member.
    - **Dashboard (10b/10d).** The run banner freezes at "running" when a bound child settles
      (`OutputSection` reads the load-time `shownRunSummary` once `executionState` goes
      terminal). `requestRunViewLoad` moves the address optimistically but keeps
      `childRunRows`/`shownRunSummary`, so Back or a run switch briefly attaches the old rows
      to the new run's steps by `stepId` (and keeps them on rollback). `SELECT_PROMPT_FOR_EDIT`
      selects by bare index on whatever view is loaded, even when its `RUN_VIEW_LOADED` was
      dropped. Status-row keys index the placeholder-augmented array, so adding/removing a
      placeholder re-keys later rows. A truncated single remaining attempt shows no attempt
      label; a running row whose `stepId` matches no step vanishes silently (log it).
    - **CLI/MCP status (10e).** `findActiveDescendant` walks the whole tree (lost its early
      exit) on the trash/retention guards. Paused descendants are listed with no liveness
      rule, so a crashed root's stale paused child shows. Children the lock lists in
      `executingChildren` whose run file is not yet active are missing (the design asked for
      the union). Each status poll re-reads and re-parses every active child's run file and
      the lock per row, and the scanner reads manifests status doesn't need. A
      `ChildRunSegmentCollisionError` inside the row's `try` drops the child and its subtree;
      `segment.startsWith("final-")` hardcodes the prefix; `currentStep` can be `NaN` when a
      child's `currentIndex` is missing. MCP `readLiveChildRun` has no liveness check, no depth
      guard, and doesn't check the final-step pass's `completedAt`. Tests missing: dead lock
      with a running child, paused child under a non-live root, `listActiveDescendants`
      itself, collision, MCP nested final-step pass.

- **Round 11 (reviewed 2026-12-03): round 10 fixes, child changes and undo.** All five steps
  landed. `npm test` green (extension 10137, ui 5583). 11a and 11e each saw one full-suite
  timeout of the known lane hang (see round 12g).
  - `f82872d51` (11a): incremental settlements (offset, restart on shrink, carried partial
    line), shared byte-level `scanTimelineLines` with `Buffer.includes` prefilter,
    `settlementKey(segment, attempt)`, streamed `readChildSummaryLine`, `clearRun(runDir)`,
    and the tests the carry list named.
  - `f20dea412` (11b): per-run row-cache eviction, first-child discovery by watching
    `children/`, shared per-client load token (`beginLoad`/`isCurrentLoad`/`endLoad`),
    `voidClientLoad` before unwatching, bind after the token check, tests, comment nit.
  - `cd1b4ff10` (11c): one `scanDescendants` generator (first-hit for the guards), the
    round 10 liveness rule with the lock's `executingChildren` union, one lock read per
    workflow, collision fallback, `parseChildRunSegment(...).pass`, MCP depth bound
    (`MAX_LIVE_CHILD_STATUS_DEPTH`) and final-pass `completedAt` skip; docs.
  - `df8723997` (11d): rows/summary cleared on optimistic navigation and restored on
    rollback, `SELECT_PROMPT_FOR_EDIT.viewAddress`, stable status-row keys, lone attempt
    label, debug log for an unmatched running row. The banner fix does not work (below).
  - `325d2e193` (11e): `child?` on undo/redo messages, `UndoRedoCoordinator` on `RunAddress`
    (root in-flight refusal, worktree walk-up, child history), `LOAD_CHILD_RUN_CHANGES`,
    **View N changes** on the row (`ChildRunChangesDialog`), run-mode step buttons send
    `child`, `REQUEST_WORKSPACE_SNAPSHOT_CONTENT.address.child`; docs, CHANGELOG. Path
    validation and the frame gate checked clean.
  - Review fix (this pass): `688a385d3` the router's `SELECT_PROMPT_FOR_EDIT` echo now
    forwards `viewAddress` (11d's webview guard dropped every echo).
  - Carried into round 12 (verified by reading the code):
    - **Banner on settle (11d, broken).** `OutputSection`'s `settledBoundChild` reads the live
      summary from `loadedWorkflows`, but `WORKFLOW_SUMMARY_UPDATED` removes terminal
      summaries from it, so a settled bound child still shows the stale load-time summary;
      the branch fires only while `activeWorkflowId` is the still-running parent, and then
      shows the parent's tokens and start. The test passes on a store state the app never
      produces. Fix on the host: push a fresh `shownRunSummary` when the bound child settles.
    - **Row cache eviction (11b).** `loadRunViewForClient` → `releaseShownRun` →
      `evictRowCaches` runs before the new view is read, so reloading the run a client
      already shows (mutation reloads, `RunLifecycleService`, `leaveShownRunView`) re-reads
      every child timeline from byte 0. The keep-check covers runs inside the evicted one
      but not its ancestors, so a client leaving child C evicts the caches parent P's rows
      share. `scanTimelineLines` has no line-length cap (`streamFileLines` has one) and lives
      in orchestration though `SubWorkflowStepRunner` imports it. An existing but empty
      `children/` is watched without its attempt dirs appearing.
    - **Status (11c).** A lock-listed child whose run file is terminal is forced to
      `RUNNING`; only a missing or idle file should be. The liveness rule is written twice
      (`GlobalWorkflowStatusService`, `mcp-server.ts`); one helper. No byte-for-byte test of a
      childless root's status JSON.
    - **Child changes UI (11e).** `childChangesDialog`/`childChangeHistories` survive
      navigation (the dialog stays open over the next view); **View N changes** does nothing
      when the history has no CLI-backed entries; an imported root offers Undo that the host
      then refuses (pre-disable it). DRY: `as unknown as` in `childRunChanges.ts`,
      `childAttemptAddress` duplicating `ChildRunRowView`'s open address,
      `isSameChildRunAddress` duplicating `WorkflowPaths.isSameRunAddress` (move both and
      `isRunAddressWithin` to a browser-safe module), `ChangesRunAddress` restating
      `RunAddress`, child-path validation written three times (`changesMessageRunAddress`,
      `parseClientChildPath`, `UndoRedoCoordinator.addressOfMessage`). Tests missing: the
      inbound `CHILD_RUN_CHANGES` and child `UNDO_RECORD_UPDATED` branches,
      `buildChildRunChangeData`, the snapshot-content cache key, an unmocked
      `ChildRunChangesDialog`, the row count refreshing after undo.

- **Round 12 (reviewed 2026-12-03): round 11 fixes, runs of this step, child deletion,
  attention badge, lane hang.** All five steps landed. `npm test` green (extension 10171,
  ui 5622) with no lane-hang timeout.
  - `9fdb7c12b` (12a): deferred row-cache eviction (after the new row run is known, skipped
    for the same run, kept for ancestors and descendants), `scanTimelineLines` moved to
    `src/utils/TimelineLineScanner.ts` with a 64 MiB line cap, attempt dirs under an
    existing `children/` watched, terminal lock-listed children no longer forced running,
    one `isLiveDescendant` helper, childless status JSON tests.
  - `8bd46f459` (12b): `SHOWN_RUN_SUMMARY_UPDATED` pushed when a bound child settles
    (`settledBoundChild` removed), child changes dialog closed and histories pruned on
    navigation, empty-history notice, imported-root Undo pre-disabled, DRY items
    (`isSameRunAddress`/`isRunAddressWithin`/`childAddressOf` in browser-safe
    `ChildRunIdentity.ts`, re-exported by `WorkflowPaths`), `ChildRunChangesFlow.test.tsx`.
  - `f8d29b476` (12c): `StepChildRunLister.ts` (`LIST_STEP_CHILD_RUNS`), `ChildRunDeleter.ts`
    (`DELETE_CHILD_RUN`, `CHILD_RUN_DELETED`), `StepChildRunsMenu` replacing
    `OpenChildRunButton`, `InlineProjectionRegistry.restoreAfterRebind` (a frame falling back
    to definition mode no longer discards the stack), docs, CHANGELOG.
  - `1a2ac3864` (12d): `awaitingInput` (pending approval or awaiting-input hook),
    `retiredChildAttention`, badge on the root's dropdown row, docs, CHANGELOG. The busy-event
    reset does not work on default settings (below).
  - `20b885362` (12e): the "lane hang" was a test fixture sharing one
    `MockHarnessIntegration` across concurrent instances; fixed with a per-instance factory,
    deterministic regression test, bug moved to `dev/bugs/implemented/`.
  - Phase 3 audit against the note (this pass): every §6 and spec "Dashboard → Delete"
    item is gone; §1–§5 are implemented. Gaps: stale docs and comments (below).
  - Carried into round 13 (verified by reading the code):
    - **Attention (12d, bug).** `CliExecutionRunner` adds `userPromptSubmit`/`preToolUse` to
      the emitted events only when `notificationPlan.installEvents` already has them, and
      `resolveHookNotificationPlan` installs only the user's raw events plus the
      awaiting-input source, so on default settings no busy event arrives after a permission
      prompt and the badge stays "waiting for input" for the rest of the turn.
      `WorkflowInstance.hookAwaitingInput` is never reset when the child leaves `RUNNING`.
      The cycle-start clear of `retiredChildAttention` pushes no summary. Retired entries
      outlive a root that is retired or disposed without a spent state. Tests missing:
      running PTY alone, cleared on the next execution, the root-`ERROR` fold guard itself,
      another workflow id's hook ignored, `userPromptSubmit` as the busy event; the tests
      reach private members through `as unknown as` and a `Proxy`.
    - **Deletion and runs menu (12c).** `ChildRunDeleter` checks the lock and manifests and
      then `fs.rm`s without the segment `withFileLock` the launcher takes; when the attempt
      dir is already gone it skips the (idempotent) anchor cleanup.
      `restoreAfterRebind` can reinstate a stack another message closed during
      `leaveRunMode`. `StepChildRunsMenu`'s unmount clears the global `stepChildRuns` slot of
      another open menu, and a mounted open menu doesn't refetch when `menu.parent`
      changes. `` `${runsButton} (${count})` `` and the `" · "` join are inline formats.
      Tests missing: attempt numbers not reused after deleting the newest attempt, a
      symlink/junction at the target refused with its target intact,
      `restoreAfterRebind` directly.
    - **Host/dashboard nits (12a/12b).** `ActiveDescendantScanner` drops a lock-listed child
      whose run file has no `_runtime.executionState` yet (treat as idle).
      The inbound `SHOWN_RUN_SUMMARY_UPDATED` handler compares `describeRunAddress` strings
      against `displayedViewAddress` while `UNDO_RECORD_UPDATED` uses
      `appliedViewAddress`; use `isSameRunAddress` and one address. Inline
      `import("./SubWorkflowTypes").RunAddress` in `WebviewMessageTypes.ts`.
      `isImportedRootRun` matches `runRef` only. `publishShownChildSummary` pushes once, so
      a manifest not yet final at that moment leaves a running summary; the publisher test
      doesn't assert the pushed summary is terminal.
    - **Docs and comments.** `docs/workflows/sub-workflow-steps.md` ~:8–25 and ~:742 still
      describe a step's child history as a lineage of its own (numbered child runs,
      Recently deleted, "a child workflow cannot be deleted on its own"). Comments still say
      "Open the child run" (`inlineAddressNavigation.ts`) and "Open run →"
      (`DashboardConstants.ts`, `RunUnavailableError.ts`, `useStepListContextMenus.tsx`).
    - **Test fixtures (12e follow-up).** Other `subWorkflowHost.integration.test.ts` cases
      still hand one recorder harness to concurrent children (`recorder.onSend`,
      `prepareSentPrompt` cases): the same latent hang.

- **Round 13 (reviewed 2026-12-03): phase 3 close-out, phase 4 design.** All five steps
  landed. `npm test` green (extension 10185, ui 5626).
  - `b9239fd22` (13a): busy events (`preToolUse`, `userPromptSubmit`) installed as
    install-only alongside an awaiting-input source (`HookNotificationPlan.busyEvents`), never
    emitted as notifications; `hookAwaitingInput` reset on leaving `RUNNING`; cycle-start
    clear pushes the summary; retired entries dropped on retire/dispose. All five hook
    scripts forward both events (Qwen checked in review).
  - `4849550c1` (13b): `ChildRunDeleter` under the launcher's segment `withFileLock`, anchor
    cleanup when the attempt is gone, `restoreAfterRebind` reinstates only unchanged frames,
    menu unmount scoped to its request (a parent change closes the menu rather than
    refetching; accepted), label formatters in `DashboardConstants.ts`.
  - `d187795ed` (13c): missing `executionState` treated as idle, `SHOWN_RUN_SUMMARY_UPDATED`
    on `isSameRunAddress` against the applied address, `import type`, `isImportedRootRun` by
    key and ref, one bounded summary retry.
  - `eb7b0e0dc` (13d): `sub-workflow-steps.md` and comments describe children inside the
    parent run. It converted no test fixtures (claimed none was concurrent; see below).
  - `bca8f3173` (13e): `dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE4_DESIGN.md`. An independent
    review confirmed its code claims (launch vs projection inheritance, `finalStep` not
    adopted by a live parent, live-parent edits strip the wrapper record, a direct child
    continue takes no lock, lazily saved revisions) but found blocking defects; see
    Decisions, round 14.
  - Review fixes (this pass, `a7913a4cf`): `HookEventMonitor` dispatches a poll's artifacts
    in timestamp order (readdir order is not name order on APFS/ext4, so a busy artifact
    could clear a later awaiting one); a Runs button shows the shared list's count only for
    its own request; the tech-support agent template no longer names **Open run →**.
  - Carried into round 14 (verified by reading the code):
    - **Attention.** `preToolUse` fires before the permission prompt for the same tool, so
      after an approval nothing clears the state until the next tool or prompt; add
      `postToolUse` as a busy event. The test seams `handleHookArtifact`,
      `requestHeadlessApproval`, `notifyExecutionCycleStarted` were made public on
      `WorkflowInstance`; make them protected behind a test subclass (the registry needs an
      instance factory seam, it calls `new WorkflowInstance` at ~:798). CHANGELOG note that
      a hook process now runs per tool call when awaiting-input is on.
    - **Host nits.** `ChildRunDeleter` `mkdir(..., {recursive: true})` of the segment's
      parent recreates `run-…/children/` for a deleted parent run (a phantom run dir);
      `RunViewPublisher`'s summary retry timer is not tracked for `dispose()` and runs for
      every non-terminal push, not only on settle, and the bounded case is untested;
      `CHILD_RUN_ROWS_UPDATED` still compares `describeRunAddress` with
      `displayedViewAddress`; `InlineProjectionRegistry.revisions` is not pruned on
      `dropClient`.
    - **Docs.** `docs/workflows/sub-workflow-steps.md` ~:907–934 ("Continuing a child run
      directly"), ~:190–194 and ~:880–881 describe a direct child continue that the code
      refuses (`ChildRunDirectActionError`); `CHANGELOG.md` Unreleased contradicts itself
      (~:35 refused vs ~:72 works) and ~:67 still describes child workflows in Recently
      deleted and a dropdown group.
    - **Test fixtures.** About 12 `subWorkflowHost.integration.test.ts` cases hand one
      harness to a parent and its child (~4567, 5184, 5272, 5380, 5492, 5785, 5887, 6020,
      9330, 10887, 11028, 11282). They pass only because each step re-creates its
      integration; the test rule and `MockIntegrationFactory`'s comment name child runs.

- **Round 14 (reviewed 2026-12-03): phase 4 design amended, round 13 carry closed.** All five
  steps landed.
  - `3dfd8e812` (14a): `dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE4_DESIGN.md` amended with
    every correction of the round 14 Decision; none reversed. Stable ids live under
    `_runtime: { stepId }` / `_runtime: { groupId }` in the run file's inline bodies (the
    `run.json` id list was not needed). It swapped 15c and 15d (the append transaction lands
    before the engine reads the join, so own-execution MCP edits are not overwritten) and
    found that launches give a child's groups random UUIDs while projection says `inline-k`
    (15a fixes it). `f67ed4223` (Nathan) marked Q5 and Q11 confirmed.
  - `edf324111` (14b): `postToolUse` is a busy event; a busy artifact older than the latest
    awaiting-input one cannot clear it; the three test seams on `WorkflowInstance` are
    `protected`, reached through an `instanceFactory` constructor parameter on
    `WorkflowInstanceRegistry`; CHANGELOG notes the extra hook runs.
  - `ae1aaed98` (14c): `ChildRunDeleter` no longer recreates a deleted parent run's
    `children/`; the summary retry timer is tracked and cleared on release and `dispose()`;
    `CHILD_RUN_ROWS_UPDATED` on `isSameRunAddress` against the applied address;
    `InlineProjectionRegistry.revisions` pruned on `dropClient`. The retry still fires for
    any non-terminal push, bounded to one; accepted.
  - `2ce12abcd` (14d): the "Continuing a child run directly" section and the Unreleased
    entries describe child runs as read-only, continued through the parent.
  - `adcea2741` (14e): `perInstanceHarnesses` in `src/test/helpers/mockHarness.ts`; the
    shared-harness host cases converted.
  - Review fix (this pass, `38c403999`): `npm test` caught 14c's new dispose test failing:
    a `dispose()` landing while the first summary read was in flight let the retry be
    armed afterwards. `RunViewPublisher` now tracks disposal. After the fix `npm test` was
    green apart from that case (extension 10190, ui 5628), which passes in isolation.

- **Round 15 (reviewed 2026-12-03): phase 4 spike, first half.** All four steps landed;
  `npm test` green (extension 10258, ui 5628). Reviewed by two independent subagent passes
  over the diffs plus spot checks.
  - `7f3ecb6ad` (15a): `src/core/InlineIdentity.ts`; ids persisted under `_runtime` in run-file
    inline bodies; the parser relaxation is run-file only (child and Test-run memory loads pass
    `runFile`); every exit strips ids (Save, Save As, Extract, `seedNewRun`, bundle
    `DEFINITION`, clipboard, timeline snapshots); launches reuse the body's group ids.
    Projection fills only its own level (`withInlineLevelIdentities`). `segmentKeptPlace`
    treats an id change before a wrapper as a move (accepted). RCS allocators were deferred
    to 15c, which did them.
  - `bd1ace45b` (15b, codex): only the pure builder, types and store registration. The launch
    inputs, shadow `run.json` and `assertChildJoinMatchesLegacy` were missing; 15c filled them.
  - `a01e5dbcc` (15c): `ChildRunStore`, `ChildDefinitionTransaction` (append, join, edit; locks
    descriptor → root run file → child copy → `run.json`), own-execution MCP append/edit routed
    to it, `mergeDiskDefinition` adopts `finalStep`, shadow check with no revision skip.
    CHANGELOG and `sub-workflow-steps.md` note that a child's own MCP changes reach its parent
    run's inline workflow.
  - `9dbc4d066` (15d): `WorkingFileManager` child mode; engine readers on the join; the child
    timeline has its own `timelineRevision` and commits a snapshot only on a built-definition
    change; `RunOutputResolver` initial revision fixed; legacy phase 2–3 inline children
    read-only. The child's revision is the root's, so a child and a root append from the same
    base conflict (one lands; accepted). Deferred: the in-memory launch (§4.3), the orphan
    fallback to the manifest's `initialDefinition`, a Mocha test for a legacy child relaunching.
  - Review fix (this pass, `a33001897`): three files left unformatted by round 14.
  - Carried into round 16 (verified by reading the code):
    - **Lost mutations.** MCP `remove_step`/`reorder_steps` from a joined child's own execution
      go through `mutateRunDefinition` (`RunContinuationService.removeStepsAtRun`/
      `reorderStepsAtRun`), which writes only the derived copy; the engine rebuilds from the
      root and the change vanishes, and the caller's revision is then refused. A manifest read
      error in `ChildRunStore` is cached as `claimsJoined: false`, so `isJoined` sends the next
      mutations down the copy-only path. A failure after the root write (copy, `run.json`
      mirror or timeline) leaves root and child out of step with no repair.
    - **Engine/nudge.** `restoreWorkflowFromWorkingFile`/`autoLoadFromWorkingFile` read the
      working file before `setWorkingFileWorkspaceRoot` and pass `workspaceFolderPath` rather
      than `getStateRoot()`, so a fresh D6 instance can load the derived copy instead of the
      join. `WorkflowInstanceRegistry.adoptChildDefinitionCommit` reloads every matching
      instance regardless of execution state or `stateRoot` (the watcher reloads only while
      active), and is untested in production form.
    - **Guards and tests.** `assertExecutedChildStepsUnchanged` treats any
      `_runtime.finalStep.phase` as started (the executor sets `phase: "queue"` at run start);
      `assertInlineIdsPreserved` checks only the active group's id; the executed-step,
      sibling-change and "writes nothing" (child copy and `run.json`) tests are missing or
      vacuous; `assertChildJoinMatchesLegacy` silently skips an unbuildable chain. The
      parser's run-file relaxation also accepts `_runtime: {stepId}` at a definition root.
      `as unknown as` in `childRunTree.ts` and the 15d test fakes.

- **Round 16 (reviewed 2026-12-03): phase 4 spike, second half; the gate passed.** All five
  steps landed; `npm test` green (extension 10296, ui 5628, packaging). Reviewed by two
  independent subagent passes over the diffs, plus spot checks of the findings.
  - `aaf5ba207` (16-fix1): `transformRemove`/`transformReorder` extracted (top-level unchanged);
    a joined child's own MCP remove and reorder commit through the transaction; partial
    commits recover forward (`reconcileLaggingChild` catches a lagging child up from the root at
    the start of the next transaction; the engine already loads the join); `finalStep` counts as
    started only in its own phase or after a pass; every step and group id checked; new
    `assertOnlyAddressedBodyChanged`; `validateContinuationTarget` reads a joined child's
    revision from the join (pulled forward from 17a). All the missing tests added.
  - `9289e21c0` (16-fix2): `ChildRunStore` fails closed on an unreadable manifest and does not
    cache it (a published child always has a manifest, so no legitimate path broke); restore
    paths set the state root first; the commit nudge matches state root and active execution
    states, tested through the production listener; the parser's stable-id relaxation is
    `STEP` boundaries only (`InlineIdentity` writes no definition-root ids); legacy relaunch
    test; typed test doubles.
  - `950b5b2a5` (16a): `src/core/orchestration/RunTreeLockHost.ts` (acquire/join/release,
    heartbeat, targeted and tree stops), built by `WorkflowInstanceRegistry` and
    `CliWorkflowInstanceFactory`, handed to instances through `executionOptions`;
    `WorkflowInstance.continueChildRunDirectly`; Q6/Q7 messages in `ChildRunDirectAction.ts`;
    `isTreeExecuting` behind `isRunInFlight`, undo and `GlobalWorkflowStatusService`.
  - `a1db542d8` (16b): CLI `continue --child` and `append --child` for joined children, JSON
    `child` root-relative (nested `subWorkflowRuns` selectors prefixed from the root); spike
    acceptance test (append lands in the root wrapper, runs, and `seedNewRun` carries it
    without `_runtime` or ids); docs and CHANGELOG.
  - `92da3d742` (16c): `transformUndoRedo` extracted in `WorkingFileManager.ts`;
    `PromptQueue.loadJoinedRun`; `WorkflowOrchestrator.syncJoinedChildUndoRedo` commits a
    joined child's undo/redo through the transaction.
  - **Gate (§10 of the phase 4 note): passed, no fallback.** The shadow comparison
    (`assertChildJoinMatchesLegacy`, now strict: it fails unless the child is genuinely
    orphaned) holds across both integration suites with only §11's exclusions plus `name`
    (accepted in round 15), and a `parallelWithCurrent` promotion in a running child keeps
    the running step's id and runtime (15c test).
  - Review fix (this pass): the `ChildDefinitionTransaction` class comment now says
    `reconcileLaggingChild` may write a lagging child before a refusal.
  - Carried into round 17 (verified by reading the code):
    - **Important: a crashed direct continue is never settled.**
      `WorkflowLockManager.normalizeStaleLocks` skips a lineage whose root run file is not in
      an active state before it walks children, and a direct continue always runs under an
      idle root, so a dead owner's child stays `running`.
    - Undo (`syncJoinedChildUndoRedo`) builds its session from an unlocked `readJoined`, and
      `transformUndoRedo` keeps that snapshot's `_runtime`, so a child that settles in between
      gets its old runtime written back; rebase runtime from the locked current state.
    - A paused direct-continued child keeps a released lease (`joinedLease`), so an in-place
      resume fails with "no longer held"; `stopPath` drops a stop aimed at an ancestor of the
      running member although `isTreeExecuting` reports that ancestor executing; `enter`
      refuses only an exact duplicate path.
    - Q7 covers continue only: a Re-run or new run of the lineage while a child holds the tree
      fails after ~5 s with the generic "Timed out waiting for runner lock".
    - `readContinuationTarget` swallows every `readJoined` error (including fail-closed
      manifest errors) and falls back to the copy; `reconcileLaggingChild` touches the child
      timeline on every transaction, even refused ones.
    - A direct continue runs in the parent's recorded execution root without a lease on a
      managed worktree; a removed worktree is unhandled.
    - Nits: `assertChildRunContinuable(…, action = "continue")` and `mcp-server.ts`'s `"edit"`
      literals; hardcoded `schemaVersion: 2` in test locks; the CLI's `RunTreeLockHosts` never
      disposed; `docs/cli/ci.md` lacks the `child` field; no depth-2 transaction test.

- **Round 17 (reviewed 2026-12-03): round 16 fixes, flip prerequisites, reader fan-out, full
  mutation arm.** Six commits landed; `npm test` green (extension 10365, ui 5628, packaging).
  Reviewed by three independent subagent passes over the diffs, with the important findings
  confirmed by reading the code.
  - `502fdf691` (17-fix1; the step shows as cancelled, but its commit landed):
    `RunTreeLockState.ts` split out; stale reclaim settles a dead direct continue's children
    under an idle root; the joined lease clears on release and an in-place resume of a paused
    direct-continued child re-enters through the host; a stop naming an ancestor stops the
    member; `enter` refuses ancestor/descendant paths; Q7 for Re-run and new runs via
    `RunnerLockCoordinator`'s `refuseLiveHolder`; CLI hosts disposed.
  - `0452d966c` (17-fix2): undo rebases runtime from the locked state by `stepId`;
    `readContinuationTarget` fails closed; reconcile touches the child timeline only when
    lagging; `withoutChildRunName`; depth-2 transaction test; `ci.md` documents `child`.
  - `2516243ef` (17-pre): joined children launch in memory (`stageChildRunLaunch`, no staged
    draft); orphans read the manifest's `initialDefinition`, which now keeps
    `_runtime.stepId` per step (additive). The launch still builds from the dispatching
    queue's in-memory wrapper (§4.4 item 3 not met).
  - `ecd2bdf88` (17a1): CLI, MCP and prior-context readers through `ChildRunStore`;
    `readParentStepRecords`; `WorkflowPaths.agentWorkingFilePath` (`CTRLYOKE_WORKING_FILE` →
    `run.json`), documented in `hooks.md`, `ctrlyoke-mcp.md` and CHANGELOG **Changed**;
    `readRunFileForDisplay` is lenient on an unreadable manifest (display only).
  - `d2563467a` (17a2): scanners, row reader stamp, shown-child watch, bundles
    (`CHILD_STATE`), `ExternalExecutionResolver`, stale reclaim
    (`ChildRunStore.settleInterruptedState`), undo workspace, `OutputHistoryManager`.
    `ChildRunStore` is lazily imported by `WorkflowLockManager` and
    `WorkflowLineageRepository` to break a cycle through `WorkingFileManager`.
  - `0ffbb45c9` (17c): joined-child final-step edits with the executed-pass guard; MCP `run`
    on `append_step`/`edit_step`/`remove_step`/`reorder_steps` with the lane check; CLI
    `step edit|remove|reorder --child`; docs and CHANGELOG.
  - Carried into round 18 (verified by reading the code):
    - **17b blockers.** `RunContinuationService.claimStepAtRun` reads and writes a joined
      child's derived copy on every step dispatch (`readRun` + `writeRunFileAtomic`), so the
      flip would fail every child step with `ENOENT`; the claim also never reaches `run.json`.
      `ChildRunStore.readJoined`'s untrusted result, `readOrphaned`'s fallback,
      `readRunFileForDisplay`'s manifest-error fallback and `readRunRuntime` all read the copy.
    - **Lost steps.** An orphan (including every bundle-imported joined child, since a settled
      root's inline ids regenerate on import) shows only `initialDefinition`: follow-ups and
      their runtime vanish. Before 17a2 the bundle carried the copy, so this regressed.
    - **Re-run writes a run before refusing.** `RunLifecycleService.seedAndExecuteAtRun` and
      `startNewRunInsteadAtRun` call `seedNewRun` before the lock acquire that raises Q7, so a
      refused Re-run leaves a never-executed RUNNING run in the lineage.
    - `acquireLock` refuses on the pre-reclaim lock snapshot; `WorkflowInstance`'s in-place
      resume checks `isTreeMember()` before `leaveTree()` clears it after `await leave()`;
      `acquireLock`'s reclaim of a dead root holder never settles that tree (the test named
      "leaves its tree to normalizeStaleLocks" asserts the gap).
    - CLI `step … --child` refuses whenever any process holds the tree (§6.4 allows the
      definition write); `activeTreeMutation` treats a missing `observer` as an MCP caller;
      MCP `append_step` with `run` validates as EDIT even for a top-level `run`.
    - Missing tests: reorder around a running group in a child, an idle child, a positive
      own-lane and a joined sibling-lane MCP mutation, an untrusted/orphaned child with no copy.
    - Minor: `statStamp` is `mtimeMs:size` only; the join returns objects shared with
      `chainCache`; `settledState`'s fallback order; `repairWorkingFileTokenTotals` reads and
      writes `run.json` outside one lock; the four MCP tool descriptions repeat one literal;
      `ChildRunDirectActionError` takes an untyped action (`"continue"`, `"re-run"` literals
      remain); `StepCommands.ts` `"edit"`; `selected.address as ChildRunAddress` in
      `mcp-server.ts`.

- **Round 18 (reviewed 2026-12-03): flip prerequisites, round 17 fixes, the flip.** Four
  commits landed; `npm test` green (extension 10387, ui 5628, packaging). Reviewed by two
  independent subagent passes over the diffs, with the important finding confirmed by reading
  the code.
  - `eb78cfcdb` (18-pre): the step claim reads the join and writes `run.json`; untrusted,
    orphaned and manifest-unreadable joined children build from the root chain or a snapshot
    plus `run.json` (`trusted: false`), and name the real cause when nothing builds; child
    timeline snapshots keep `_runtime.stepId` and an orphan joins the newest one (bundle
    round trip keeps follow-ups); `statStamp` adds `ino`/`ctimeMs`; the join returns copies;
    `RunFileReader.ts` leaf module, static imports; token repair under the `run.json` lock.
  - `29704f7ec` (18-fix1): Q7 checked before seeding a Re-run or new run; `acquireLock`
    refuses on a fresh read and settles a reclaimed dead holder's tree; the resume race;
    typed `ChildRunDirectActionError` actions; a direct continue in a removed worktree is
    refused.
  - `f93eff2ec` (18-fix2): publish rebuilds a joined child from the root file's wrapper under
    the root file lock (trusted read); CLI `step … --child` definition writes allowed while
    another process holds the tree; typed `scopedMcpMutation` caller flag; MCP `append_step`
    keyed on the child address; `MCP_MUTATION_RUN_DESCRIPTION`; the missing tests.
  - `4a7abc154` (17b, the flip): a joined child writes only `run.json` (`writeJoinedChildState`);
    one lock path (`ChildRunStateFile.runWriteLockPath`/`withRunWriteLock`); the launch-context
    anchor is kept over an empty definition; a joined queue's `workingFilePath` is its
    `run.json`; `assertChildJoinMatchesLegacy` removed and replaced by
    `assertJoinedChildrenHaveNoCopy` in every sub-workflow scenario's teardown.
  - Fixed in review: `97de1e825`. 18-fix1's reclaim stopped the run being resumed (a resume
    commits RUNNING before taking the lock, and `settleDeadRunTree` stopped the root whatever
    `runRef` the acquirer named); it now skips the root when the acquirer takes over the same
    run, and still settles its children.
  - Carried into round 19 (verified by reading the code unless marked):
    - `PromptQueue.promoteChildRun` calls `loadPrompts(result.launchedDefinition)` on every
      joined launch, which resets the state machine (`stopped: false`), `results` and group
      runtime; a stop requested during child preparation may be lost (unconfirmed). Swap only
      when the root's build differs, and only the definition. `rebuildChildChain` is called
      with attempt 1, not the published attempt.
    - CLI `step edit --child` is refused (`lockCovers`) for a child executing under a direct
      continue but allowed for one executing under its running root; §6.4 allows definition
      writes in both, with the running-step guards. Docs don't describe the case.
    - The direct-continue worktree check (`assertDirectlyContinuable`) runs its own `stat`
      instead of `validateRecordedWorktree`, ignores `directoryState` and lifecycle, and says
      "Managed worktree directory is missing" for a non-managed root.
    - The lock-read-then-refuse Q7 check is duplicated in `cli.ts` (`assertLineageAvailableForCli`)
      and `RunLifecycleService`; `WorkflowOrchestrator.ts` still passes `"edit"` to
      `validateContinuationTarget`.
    - A joined child whose `run.json` vanished while its directory stays falls into the
      self-contained write branch and writes a WorkingFile-shaped `run.json`
      (`ChildRunStateFile.joinedChildStatePath`, `withRunWriteLock`); fail closed instead.
    - `claimStepAtRun` calls `ChildRunStore.isJoined` before falling back, so a file child with
      an unreadable manifest can no longer claim (suspected).
    - Token repair takes a `run.json` lock for file children and reads the copy when a joined
      `run.json` is unparsable (misleading ENOENT). `readSnapshotDefinition` rescans the whole
      `events.jsonl` on every orphaned/untrusted display read (no cache).
    - Tests: `assertJoinedChildrenHaveNoCopy`'s `checked` count is ignored; `assertNoDerivedCopy`
      passes when the directory doesn't exist.
    - `PromptEditorSupportService.ts` ~1561 returns the nonexistent copy path for a shown child
      (only its directory is used; 18a should return `run.json`).

- **Round 19 (reviewed 2026-12-04): round 18 fixes, dashboard follow-ups, "+N follow-ups".**
  All five steps landed; `npm test` green (extension 10410, ui 5653, packaging). Reviewed by
  two independent subagent passes over the diffs, with the important findings confirmed by
  reading the code.
  - `a4dcce1c3` (19-fix1): `promoteChildRun` adopts the root's build only when it differs and
    keeps the stop state and runtime; `rebuildChildChain` gets the published attempt; CLI
    `step … --child` definition writes allowed while a direct continue holds the tree;
    direct-continue worktree check after the lock, in a new core
    `RecordedWorktreeValidator.ts`; one Q7 helper (`assertLineageAvailable` in
    `RunTreeLockState.ts`); the `"edit"` literal.
  - `37a4d6d38` (19-fix2): `ChildRunStateMissingError` for a write or lock aimed at a joined
    child's missing `run.json` (`joinedChildStatePathForWrite`); `isJoinedOrOwnFile` claim
    fallback; token repair locks `run.json` only for joined children; `snapshotCache` keyed by
    the timeline stat stamp; `assertNoDerivedCopy` requires `run.json`; host scenarios assert
    `checked > 0` or opt out with `expectNoJoinedChildren(reason)`; the prompt editor names a
    joined child's `run.json`.
  - `8a1be3de1` (18a): run-mode sessions built from the join; `commitChildDefinition` port;
    per-frame `applyReadOnly`; router gate option `joinedChild` admitting step edits, undo
    sync, the composer's queue/run actions (not RUN_PARALLEL) and new `CONTINUE_CHILD_RUN`;
    16c's undo arm moved behind the frame's session; Continue/Run continue the child
    directly and re-bind the frame to the live child for Stop.
    `joinedChildRunFrames.integration.test.ts`.
  - `c6ed99daa` (18b): editable joined run-mode frames (executed steps locked through
    `useRunModeSelectionLock`), composer Queue/Run, header Continue, `PARENT_CONTINUED_NOTE`
    banner on `InlineProjectionViewFrame.parentContinued`, zundo kept across the frame's own
    commit; phase 3 follow-up tooltip deleted; docs, CHANGELOG.
  - `225ca1971` (18c): `SubWorkflowOutput.stepCount`, `ChildRunRowData.followUps`, the row
    label; docs, CHANGELOG.
  - Carried into round 20 (verified by reading the code unless marked):
    - **Important: sibling attempts and passes share one wrapper body.** An edit addressed to
      one attempt or `final-<pass>` child is guarded only against that child's own `run.json`
      (`ChildDefinitionTransaction.mutate` → `assertExecutedChildStepsUnchanged`), so editing
      step 3 through pass 2 (stopped after step 1) rewrites step 3 that pass 1 already ran.
      Reachable from the dashboard (every joined frame, older attempts included, is editable)
      and from CLI/MCP since round 17. See Decisions, round 19.
    - **Important: launch swap leaves `results` stale.** When `promoteChildRun` adopts a
      changed root build (`PromptQueue.ts` ~2913), `state.steps` is replaced but
      `state.results` is kept, so an added step has no result entry (`markStepAsSent`,
      `skipStepState`, `failStepState` return early) and edited steps keep the old prompt.
      The test asserts `after.results === before.results` on a same-length change.
    - `RecordedWorktreeValidator.validateRecordedWorktree` duplicates the private
      `UndoRedoCoordinator.validateRecordedWorktree` and its ancestor walk
      (`resolveUndoExecutionWorkspace`); make the undo coordinator use the core module.
      `PromptEditorSupportService.resolveViewedWorkingFilePath` was made `protected` only for
      a test. `ChildLaunchPublication.test.ts` monkeypatches the `rebuildChildChain` export.
      Test literals `"stopped"`, `"named"`; a `runTreeLockHosts.enter` override restored
      outside `finally`. Launch preparation repeats inside the segment lock on retry with the
      first try's manifest `launchContext` (low risk). The `cli-subworkflow` teardown still
      ignores `checked`.
    - **Router address check.** The `joinedChild` gate admits `EXECUTE_PROMPT` Run and the edit
      types by message type; a RUN-addressed message from a joined frame falls through to the
      bound parent (`executeEphemeralPromptOnBoundExecutor`). Require the mutation address to
      equal the top frame's address.
    - `parentContinued` keys on the wrapper's `completedAt`, which a failed step also gets, so
      the note shows for a failed child that a parent continue will re-enter (§7.1).
    - A completed child with queued follow-ups has no Continue (only `STOPPED`/`ERROR`).
    - `startDirectChildContinue` overwrites `directChildContinues` unconditionally; a
      double-clicked Continue can delete the first run's settle entry.
    - Stop is unavailable while a direct continue prepares (re-bind happens after `prepared`).
    - "+N follow-ups": orphaned (untrusted) joined children are counted; the `readJoined`
      fallback calls `readJoined` again; `SubWorkflowStepRunner`'s `catch {}` logs nothing;
      the `settle(2, 0)` test is vacuous (attempt 2 is a file-child fixture).
    - Webview tests cast `as unknown as` view addresses; `useInlineTestRunControls`
      re-derives the editable-frame predicate instead of `useIsEditableRunModeFrame`.

- **Round 20 (reviewed 2026-12-04): round 19 fixes, Q11 switch, cleanup.** All five steps
  landed; `npm test` green (extension 10433, ui 5655, packaging). Reviewed by two independent
  subagent passes over the diffs; the important findings confirmed by reading the code. The
  `committed` end-condition preset was relied on for every step.
  - `f970c7841` (20-fix1): `promoteChildRun` rebuilds `results` on a launch swap
    (`createPendingResult`); `RecordedWorktreeValidator` is the single source for undo's
    worktree check and ancestor walk; `resolveViewedWorkingFilePath` private again; a launch
    retry rewrites the staging manifest's `launchContext`; `cli-subworkflow` teardown asserts
    `checked > 0` with per-scenario opt-outs.
  - `62de1bd6b` (20-fix2): the transaction's executed/started guards take the union over
    sibling attempts and `final-<pass>` children; joined frames' mutations must target the
    frame's address (`assertTargetsShownJoinedChildRun`); `parentContinued` per the round 19
    rule; `directChildContinues` owner-only; Stop latched while a direct continue prepares
    (`preparingDirectContinues`, router option `preparingChild`); "+N follow-ups" nits.
  - `9533f52c4` (20-fix3): Continue on a completed child with a queued step (host:
    `assertRunHasWorkToContinue`'s `hasQueuedWork`); `isEditableRunModeState` single-sources
    the editable-frame predicate; webview address builders `test/fixtures/viewAddresses.ts`.
  - `7adb8405a` (18d): the launch records `authoredWorkingRoot(parent)` as the inherited root
    (`inheritedParentRootOf`, `InlineSubWorkflowMaterializer.ts`); old records replay as
    recorded; `CHILD_DEFINITION_BUILDER_VERSION` unchanged (the builder did not change).
  - `2cacc44f5` (18e): `assertChildRunActionAllowed` gained a `joined` flag (a no-op: joined
    edit/append already returned early); `createChildRunDraft` renamed
    `createFileChildRunDraft`; CHANGELOG rewritten. The shadow writes were already gone in
    `4a7abc154`; the dead-method scan found nothing in phase 4 files.
  - Spec: the phase 4 design note's §12 amendments applied to the body in this review.
  - Carried into round 21 (verified by reading the code unless marked):
    - **Important: completed-step edit skips the address check.** `UPDATE_PROMPT` with
      `rewindCompletedStep` and a RUN address goes to `updateCompletedPromptInQueue`
      (`WorkflowStepHandlers.ts` ~237), which never calls `assertTargetsShownJoinedChildRun`, so
      a stale root-addressed edit from a joined frame rewinds the root.
    - **Important: Dry Run preview uses the backfilled root.**
      `ExecutionPreviewService.buildSubWorkflowStepPreview` (~1074) passes `request.workflow`
      (the working file) to `materializeInlineSubWorkflow` without `authoredWorkingRoot`, so a
      dashboard Dry Run of a resumed run previews a child with stale settings. The
      `SubWorkflowStepRunner` ~796 change has no test.
    - **Sibling reads are unlocked and fail open** (`ChildDefinitionTransaction.ts` ~300-330):
      a live sibling can start a step between the read and the commit; an unreadable or
      newer-version sibling `run.json` is skipped. The sibling view re-implements
      `joinChildRun`; `assertInlineIdsPreserved` checks only the own child.
    - Stop window: after the preparation latch clears, `republishShownRun` is still in flight
      and a Stop is refused; the post-race `stopRequested` branch is dead; a republish failure is
      only logged after the caller resolved.
    - `validateContinuationTarget` no longer enforces trust for a completed untrusted child with
      a queued step (callers check `assertChildRunContinuable` first; the test was weakened).
    - The queued-work predicate exists twice (host `!hasStarted && terminalStatus === undefined`,
      webview `!hasStartedLive`) and neither ignores disabled steps. `continue --child` on a
      completed child with a queued step is undocumented for the CLI.
    - `assertChildRunActionAllowed`'s `joined` parameter is redundant; its test covers a
      combination no caller produces. `createFileChildRunDraft` also stages inline children
      below a file child (misleading name and comment). `Header.tsx` ~529 comment still says the
      child view is read-only until phase 3.
    - Tests: `as unknown as` in `ChildRunDirectAction.test.ts`, `ChildInheritedRoot.test.ts`,
      `ChildDefinitionTransactionSiblings.test.ts` and the new `joinedChildRunFrames` cases
      (orchestrator internals); `createDirectChildContinueInstance` override never restored;
      `ChildLaunchPublication.test.ts` patches prototypes and its published-attempt case can't
      tell attempts apart; `"sent"/"failed"/"skipped"` flow-control literals there; the
      prompt-editor `run.json` assertion was dropped rather than moved.

- **Round 21 (reviewed 2026-12-04): round 20 fixes, phase 5 design note.** All four steps
  landed; `npm test` green (extension 10445, ui 5656, packaging). Reviewed by two independent
  subagent passes over the diffs plus a phase 4 requirement audit; the important findings were
  confirmed by reading the code. The `committed` end-condition preset was relied on for every
  step.
  - `edb8356ce` (21-fix1): the transaction holds every existing sibling's `run.json` lock
    (order: root descriptor → root run file → own `run.json` → siblings sorted by path; no path
    takes a root lock while holding a `run.json` lock); an unreadable, malformed or newer
    sibling refuses every action, appends included (matching the own child); sibling views
    through `joinChildRun` (`siblingViewOf`); `assertInlineIdsPreserved` per sibling.
  - `c38af223c` (21-fix2): `updateCompletedPromptInQueue` runs `assertTargetsShownJoinedChildRun`
    (the audit found no other unguarded admitted mutation); the preparation latch is held
    through the republish and a latched Stop throws `DirectContinueStoppedError`; a republish
    failure is logged at warn and the run continues; `readContinuationTarget` asserts trust, so
    `validateContinuationTarget` refuses an orphan; a skipped wrapper counts as continued;
    test seams in `ChildLaunchPublication.test.ts`.
  - `4a4b6d5cb` (21-fix3): Dry Run previews an inline child from `authoredWorkingRoot`; one
    queued-work predicate `isQueuedChildWork` (`src/utils/StepStatusDerivation.ts`, ignores
    disabled steps) for host and webview; `assertChildRunActionAllowed(address, action?)`;
    `createSelfContainedChildRunDraft`; docs and CHANGELOG for `continue --child` on a
    completed child with a queued step.
  - `6d33b7ad3` (21-design): `dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE5_DESIGN.md`, reviewed
    in this pass (see the Decision "Phase 5 design note review (round 21 review)").
  - **Phase 4 is complete.** The requirement audit found no missing phase 4 deliverable; the
    phase 2–4 design notes moved to `dev/implemented/` in this review. The remaining items are
    carried below.
  - Carried into round 22 (verified by reading the code unless marked):
    - **Stop window after the latch clears.** In `startDirectChildContinue`
      (`WorkflowOrchestrator.ts` ~6255) the latch clears in the callback's `finally`, but the
      continuation still rewinds or claims its step after the callback returns. A Stop then
      reaches the tree member's `stop()` before any step runs; whether that latches on the
      instance is unverified (reviewer's claim: the stop is lost and the child runs on).
    - `assertDefinitionActionAllowed` (`RunContinuationService.ts` ~2178) still exempts joined
      children before `assertChildRunActionAllowed`; the required refusals (rewind inside a
      child, settings edits) on a joined child are not pinned by a test (unverified).
    - Sibling `fs.access` errors other than `ENOENT` are rethrown without naming the sibling;
      the "two siblings both settle" test cannot detect a lock-order deadlock (both serialize on
      the descriptor) and over-claims.
    - `PromptEditorSupportService.test.ts` monkey-patches static
      `ChildRunStore.readRunFileForDisplay`; `as unknown as` remains there (~124, ~426) and in
      `joinedChildRunFrames.integration.test.ts` (~694); `SubWorkflowAuthoredLaunch.test.ts`
      reaches `runner["prepareSubWorkflowLaunch"]` with `as never`; the stop-latch test patches
      live objects.
    - `isQueuedChildWork` has no direct unit tests (Mocha or Vitest), including the
      `terminalStatus`-without-start case.
    - Docs: `docs/cli/ctrlyoke.md` ~1150 (`CTRLYOKE_WORKING_FILE` inside an inline child names
      `run.json`), ~343 (`continue --child` on a completed child with a queued step), ~154
      (point at `continue --child`/`append --child`); the CHANGELOG lacks the 0.10.0-or-earlier
      inheritance note.

- **Round 22 (reviewed 2026-12-04): phase 4 leftovers, phase 5 note, 23a.** All five steps
  landed, one commit each; `npm test` green (extension 10486, ui 5657, packaging). Reviewed by two
  independent subagent passes over the diffs; the important findings were confirmed by reading
  the code. The `committed` end-condition preset was relied on for every step.
  - `418b4ade6` (22-fix1): a runtime-only `skipMerge` flush whose queue revision is behind disk
    merges disk definitions first (`mergeDiskSteps`, memory `_runtime` kept), so a transaction
    commit to a running root survives a token-totals flush, in the CLI too.
    `persistDefinitionMutationDirect` keeps its base-revision refusal. New
    `ChildDefinitionRuntimeFlush.test.ts` (depth 1 and 2).
  - `d7fcc9872` (22-fix2): the Stop window after the latch is closed (`beginPreDispatchStartup`
    runs before `onPrepared`, so a Stop takes the startup branch); sibling `fs.access` errors name
    the sibling; the stop-latch test uses a seam. **Item 2 (pin the joined-child refusals:
    rewind inside a child, Re-run, settings edit) was deferred** by the step; carried below.
  - `b2b1a88fa` (22-fix3): `isQueuedChildWork` Mocha and Vitest tests; the
    `ChildRunStore.readRunFileForDisplay` patch replaced by a protected seam;
    `prepareSubWorkflowLaunch` protected with a test subclass; CLI docs (`CTRLYOKE_WORKING_FILE`
    in an inline child, `continue --child` on a completed child, `--child` pointers) and the
    0.10.0 CHANGELOG note.
  - `a2b2322d6` (22-note): the round 21 corrections and PQ1–PQ5 applied to the phase 5 note; §12
    re-split. This review corrected §2.6 further (see Decisions, round 22).
  - `449a2db99` (23a): `ResolvedWorkflowSnapshot` types, schema (the note's fallback:
    `definition` is `{type: object}` and the parser validates it, because the recursive form
    flooded the schema walkers), opt-in walker `SNAPSHOT` descent (rebaser and bundle analyzer
    don't descend), authored refusal including top-level file steps, `stripRunOnlyStepContent`,
    `ResolvedWorkflowSnapshot.ts` carry wired into `PromptQueue`, RCS and `commitInlineWrapper`.
    `withoutInlineRuntime` was folded into `stripStepRuntime`.
  - Carried into round 23 (verified by reading the code unless marked):
    - **Important: `finalStep` edits skip the carry.** `buildMergedFinalStepEdit`
      (`WorkflowStepSanitizer.ts` ~968, used by RCS `transformFinalStep` and
      `WorkflowInstance.updateFinalStepInQueue`) spreads the existing step, so a path change keeps
      a stale snapshot, and a client-supplied nested snapshot inside an inline `finalStep` body is
      not dropped.
    - **Important: the definition-mode commit drops snapshots on its own level.**
      `commitInlineWrapper` (`WorkflowOrchestrator.ts` ~4705) carries by stable id, but the
      committed body arrives without ids (`toAuthoredInlineDefinition` strips them), so a file
      wrapper directly in it loses its snapshot (live once 23d1 records them). Neither that carry
      nor its new authored check has a test.
    - **Important: joined-child refusals unpinned.** `assertDefinitionActionAllowed`
      (`RunContinuationService.ts` ~2173) returns early for every joined child when `action` is
      undefined (every definition mutator); whether rewind inside a child and settings edits are
      refused elsewhere (`assertOnlyAddressedBodyChanged`, the CLI's `--child` operation filter,
      the dashboard) is unverified and untested.
    - `carryStep` returns a non-workflow step unchanged, so a snapshot left on a step that
      changed kind survives. `as unknown as` in production (`ResolvedWorkflowSnapshot.ts` ×4,
      `PromptFileParser.ts` `checkSnapshotField`); the `inlineWorkflowIssues` doc comment still
      says a file path has nothing to validate.
    - CLI `--force` overrides change step definitions in memory without a revision bump, then
      `updateWorkingFile(true)` (`src/cli.ts` ~2492); if another writer moved the run file in
      between, the merge now drops the forced harness/model (before, it dropped the other
      writer's change). Narrow window, not reproduced.
    - Tests: `ChildDefinitionRuntimeFlush.test.ts` never checks a step's memory `_runtime`
      (e.g. the wrapper's `startedAt`) survives the merge, has identical ternary branches (~156)
      and casts; `isQueuedChildWork` tests miss the `status` field (`RUNNING`/`PENDING`) the
      webview passes; `SubWorkflowAuthoredLaunch.test.ts` ~26 added `as unknown as PromptQueue`;
      `PromptEditorSupportService.test.ts` still patches `nodeFs.promises.stat`/`readFile`.
    - Nits: the sibling error always says "sibling attempt" (also for `final-<pass>`); the
      generated schema doc types `resolvedWorkflow` as "Step runtime".

- **Round 23 (reviewed 2026-12-04): 23a fixes, snapshot plumbing, recorder.** Five commits, one
  per step; `npm test` green (extension 10520, ui 5657, packaging). Diffs reviewed by two
  independent subagent passes; the important findings were confirmed by reading the code. The
  `committed` end-condition preset was relied on for every step. Two fix steps were partial
  (codex `gpt-6.1-terra` again; 23-fix2 committed about a quarter of its scope and said so).
  - `715fb0865` (23-fix1, **partial**): `buildMergedFinalStepEdit` carries snapshots (both
    callers share it); `carryStep` drops a snapshot from a non-workflow step; the
    `inlineWorkflowIssues` doc comment. **Not done:** the definition-mode commit's own-level
    carry (`commitInlineWrapper` passes `keepIdentities: true`, but no test proves a file
    wrapper directly in the committed body keeps its snapshot) and the production casts
    (`ResolvedWorkflowSnapshot.ts` ~56, ~188–190; `PromptFileParser.ts` ~271, ~2021).
  - `e5c91b51c` (23-fix2, **partial**): `ChildDefinitionRuntimeFlush` asserts memory `_runtime`
    survives; `isQueuedChildWork` `status` cases; the sibling error names a `finalStep` pass.
    **Not done (deferred a second time):** the joined-child refusal matrix, CLI `--force` vs a
    concurrent writer, typed fakes in `SubWorkflowAuthoredLaunch.test.ts`, the
    `PromptEditorSupportService.test.ts` fs seam. The step noted that the transaction builds a
    child's body from the existing root settings, so a settings change may be discarded rather
    than refused (23b2's root-key guard now refuses it; unpinned through public entry points).
  - `93c6b6181` (23b1): `wrapperBodyOf`/`withWrapperBody`, used by `resolveInlineWrapper`,
    `resolveInlinePath` and `replaceInlineWrapper`; `ChildDefinitionInputs.source`/`snapshot`;
    the builder's file branch (restores `schemaVersion`); `buildChildLaunch` for a file seed;
    `resolvedWorkflow` carried in `buildSubWorkflowStepFromSource`; shadow suite over
    `src/test/fixtures/prompts`.
  - `7e65e148e` (23b2): `rebuildChildChain` file levels and the orphan rule (path and hash,
    kind mismatch either way); the transaction's file arm, `sourcePath`/`trustedExternalRoots`
    refusals and a new root-key guard; `timelineDefinitionHashOf`; `childRunTree` file helper;
    the sibling suite now runs for inline and file wrappers (`git diff -w`: no case lost).
  - `f51f440a9` (23c): `ChildSnapshotRecorder` (descriptor → root run file locks, verified read,
    chain rebuild, `assertOnlySnapshotsAdded`, batched first-writer-wins, anchored write via
    `writeRunFileAtomic`, revision bump); `onDidCommit` widened to `RunAddress` (the registry's
    `adoptChildDefinitionCommit` already matches a root address).
  - Carried into round 24 (verified by reading the code unless marked):
    - **Important: `resolveInlineWrapper`/`resolveInlinePath` now return file wrappers with a
      snapshot, but dashboard callers cast `.workflow` to a body**
      (`InlineProjectionService.ts` ~1571, ~1654, ~1766, ~2036; `InlineChainMaterializer.ts`
      ~59, ~82). Unreachable until 23d1 records snapshots; then a frame crossing a file wrapper
      projects a string. Must be closed before or with 23d1 (see Decisions, round 23).
    - `replaceInlineWrapper` without `keepIdentities` now leaves nested `resolvedWorkflow` in
      authored output (no production caller; untested).
    - Recorder: `stepAt`/`containerAt` re-implement body navigation instead of
      `findInlinePathStep`/`wrapperBodyOf`; the root preflight (claims-joined, newer root,
      `pendingEdit`, verify) is re-typed from the transaction rather than shared; it also locks
      the parent child's `run.json`, which §3.3 does not (see Decisions). Tests: live-queue
      adoption uses a hand-written listener with reference equality instead of the registry
      path; the "timelineRevision does not move" assertion is vacuous (the recorder never writes
      `run.json`); the running-root flush case never asserts the flush wrote; no negative
      `assertOnlySnapshotsAdded` cases; casts in the test.
    - `siblingKind` hardcodes "finalStep pass" (labels belong in `FinalStepLabels.ts`) and also
      says it for another attempt of the same pass; untested.
    - 23b1/23b2 test gaps: no file `finalStep` at level 2, no builder-version warning case, the
      shadow suite skips the integration suites' child files and never collides settings keys;
      depth 3 mutates only the deepest level and has no nested orphan; the timeline-revision
      case is not exercised through `reconcileLaggingChild`; "root running" only flips
      `executionState`.
    - The root-key guard (`ChildDefinitionTransaction.ts` ~628) copies `projectionRootOf`'s
      destructuring; `WrapperBody.kind` uses string literals instead of
      `SUB_WORKFLOW_SOURCE_KINDS`; `withWrapperBody` casts; `parallelGroups: []` omitted on a
      file build (compensated in `rewriteCopy`).

- **Round 24 (reviewed 2026-12-04): round 23 fixes and the switch (23d1).** Five commits; step
  110 (24-fix2) failed mid-gate and its resumed session (111) finished and committed it. `npm
test` green (extension 10561, ui 5657, packaging). Diffs reviewed by two independent subagent
  passes; the important findings were confirmed by reading the code. The `committed`
  end-condition preset was relied on for every step. All five steps did their full scope this
  time (`gpt-6.1-sol` on the three codex steps).
  - `82e2a0ab7` (24-fix1): the joined-child refusal matrix through public entry points
    (`ChildRunRefusalMatrix.test.ts`, CLI integration, `McpServerChildRuns`, the router gate,
    `WorkflowStartupPipeline`); `assertDefinitionActionAllowed` already refused re-run,
    continue and rewind, so no production fix was needed there. `rootKeysOf` is the shared
    root-key helper and the guard names the changed keys. CLI `--force` saves through
    `PromptQueue.commitInPlaceStepEdits` (`persistForcedStepOverrides`, 3 retries); the step
    found the overrides never reached the saved steps after a restore, even without a
    concurrent writer. Typed fakes and the `PromptEditorSupportService` fs seam.
  - `3b1152272` (24-fix2): dashboard callers of the widened resolvers check the accessor's
    `kind` and keep refusing a file level (`dashboardInlineDefinitionAt`); `replaceInlineWrapper`
    strips nested snapshots; the definition-mode commit re-keys before carrying, with tests;
    `WrapperBody.kind` from `SUB_WORKFLOW_SOURCE_KINDS`.
  - `cd6730cc4` (24-fix3): `ChildDefinitionPreflight.ts` shared by the transaction and the
    recorder; shared navigation (`findAuthoredInlinePathStep`); root locks only; real registry
    adoption, flush, revision-conflict and timeline-hash tests; negative
    `assertOnlySnapshotsAdded` cases; `siblingKind` from `formatFinalPassPhrase`.
  - `49052000d` (24-fix4): the shadow suite also wraps the integration suites' child fixtures
    (`src/test/helpers/fileChildShadow.ts`), settings collisions, level-2 file `finalStep`,
    builder-version warning; depth-3 mutations at every level, nested orphans,
    `reconcileLaggingChild`. Production: an authored `parallelGroups: []` survives into a
    snapshot (see Decisions, round 24) and `rebuildChildChain` now logs the builder-version
    warning.
  - `cb651cd49` (23d1): one launch path. A sequential file step reuses the recorded snapshot or
    reads the file once, records it and launches from it; a group records its members in one
    `recordGroupSnapshots` batch after `prepareParentCheckoutForGroup`;
    `PromptFileParser.parsePromptFileContent`; `parseSubWorkflowChild`'s re-read,
    `hasSubWorkflowChildChanged` and `ParsedSubWorkflowFile` deleted; one `source` shape
    (`definitionSeed`, `referenceBase`); `startChild` one load call; `promoteChildRun` refuses a
    file launch without a snapshot; 57 file-child opt-outs removed (4 re-added with true
    reasons, verified). Extra fix: `mergeWorkflowStepUpdate` drops a recorded snapshot when the
    wrapper's `workflow` path changes (reaches MCP, CLI, RCS and the dashboard).
  - Fixed in this review: removed three CHANGELOG **Changed** entries (24-fix2/3/4) that
    described internal mechanics of the unreleased feature; 24d rewrites the sub-workflow
    entries.
  - Carried into round 25 (confirmed by reading the code unless marked):
    - **Important: a file member prepared outside group dispatch never records its snapshot.**
      `prepareParallelSubWorkflowMember` always defers the record (`SubWorkflowStepRunner.ts`
      ~1103), and only `dispatchParallelGroup` calls `recordGroupSnapshots`
      (`WorkflowExecutor.ts` ~1550). A `parallelWithCurrent` promotion or a late join
      (`preflightGroupMember`, incl. MCP appends) launches a file child whose snapshot is not in
      the root run file, so `promoteChildRun` refuses it. §3.2 says late joiners take the
      sequential path (§3.1). Untested.
    - **Important: `--force harness` keeps a step's model under the new harness.**
      `applyAddressedCliPropertyOverrides` (`src/cli.ts` ~2476) applies the overrides to
      `getWorkflowFile()` first, then `persistForcedStepOverrides` applies them again with the
      already-changed root harness, so a step with a `model` and an inherited harness keeps its
      model while the first pass's notice says it was dropped. Untested.
    - Launch path (minor): one bad entry in a batched record fails every member (§3.3 says
      that step's start); a lost first-writer race swaps only the seed and path, not
      `worktreePlan`/`displayName`, and the sequential cycle check used the loser's path;
      `FakeChildSnapshots.read` ignores `workflowRef`; WORKTREE_COLLISION coverage for a
      re-prepared member was lost with the rewritten maxParallelSteps test; `source` lost its
      discriminated union (a FILE source without `definitionSeed` type-checks; an unseeded
      INLINE source loads `{}`) and the source-kind type is spelled twice; stale comments
      (`SubWorkflowStepRunner.ts` ~160, ~182); `withStrictCleanupFailure`'s doc comment sits on
      `fileSeedSourcePath` (`WorkflowInstance.ts` ~392); casts and a prototype patch in the
      rewritten "no recorded launch scope" integration test, which lost its imported-run case.
    - Fix commits (minor): production casts moved rather than removed (`carryStep` takes
      `object`, `ResolvedWorkflowSnapshot.ts` ~82, ~134, ~190, ~201; `rootKeysOf`,
      `projectionRootOf`); `withWrapperBody`'s `EmptyWrapperBody` overload exists only for the
      transaction's outside-body guard; the MCP leg of the matrix is a tool-name regex; the
      rebuild warning is logged on every rebuild; `"parallel" in item` literal in
      `findAuthoredInlinePathStep`; `createContextExpander` splits a JSDoc from its method in
      `PromptEditorSupportService.ts`. PLAUSIBLE: the definition-mode carry matches by
      position, so reordering two file wrappers may drop both snapshots.
    - CHANGELOG `[Unreleased]` lines 42 and 101 still say file children "remain refused"
      (23d2 fixes them with the docs).

- **Round 25 (reviewed 2026-12-04): round 24 fixes, 23d2 and the dashboard host (24a).** Four
  commits, one per step, all on full scope; `npm test` green (extension 10597, ui 5657,
  packaging). Diffs reviewed by two independent subagent passes; the important findings were
  confirmed by reading the code. The `committed` end-condition preset was relied on for every
  step. Three steps ran on codex `gpt-6.1-sol`, 24a on claude `sonnet`.
  - `8aa97e138` (25-fix1): every preparation outside group preflight records at once
    (promotion, late join, MCP append merged from disk, a member re-prepared from an edited
    wrapper); `ChildSnapshotRecorder.record` returns per-entry `ChildSnapshotOutcome`s, so one
    changed wrapper fails only its member's start; `fileLaunchOf` rebuilds display name,
    worktree plan, cycle check and D4c result from the race winner on both paths;
    `FakeChildSnapshots.read` honours `workflowRef`; WORKTREE_COLLISION coverage for a
    re-prepared member; `SubWorkflowLaunchRequest.source` is a union again (one source-kind
    type, no `{}` fallback); stale comments; the missing-scope test is scoped and its
    imported-run case restored.
  - `6191ce939` (25-fix2): `persistForcedStepOverrides` re-reads root and steps per attempt and
    applies the overrides once against the loaded harness (notices from the attempt that
    saved; `PromptQueue.adoptDiskDefinition` on a conflict); casts removed from
    `ResolvedWorkflowSnapshot`, `rootKeysOf`, `projectionRootOf`, `ChildDefinitionPreflight`;
    `maskWrapperBody` replaces the `EmptyWrapperBody` overload; the builder-version warning
    logs once per child address and hash pair. The reorder carry **did** drop both snapshots;
    it now matches by stable id with a unique `workflow`-ref fallback.
  - `260a7810a` (23d2): the 256 KiB size warning (`ChildSnapshotRecorder`, tested at the
    boundary); behaviour tests (relative `@` and nested `workflow:` beside `sourcePath`, own
    trust roots, reused-snapshot cycle, rewind with a follow-up, `finalStep` pass 2 runs pass
    1's append, Re-run reads the edited file, `history steps --json` and MCP carry no
    snapshot; `--var` and delayed admission were already covered); docs and the two stale
    CHANGELOG lines. Flush cost with a 1 MiB snapshot: token-totals flush 0.76 → 6.2 ms mean,
    definition commit 1.15 → 8.6 ms mean (in the commit body). **Unrequested production
    change:** a script-path fallback beside the file child's source (`EndConditionEvaluator`
    `resolveDefinitionScriptPath`), documented as "headless only" though it applies to every
    file child; see Decisions, round 25.
  - `14f2b2861` (24a): `materializeInlineChain` builds file levels (file rules, reference base,
    stem display name); `stepKindToken` per source kind; `InlineProjectionService` opens file
    levels in both modes, commits definition-mode edits to the copy, refuses a changed
    `trustedExternalRoots` (`assertFileTrustedRootsUnchanged`); `ResolvedWorkflowSourceCheck`
    (sha256 of the raw bytes, same as the recorder; cache keyed by path with an mtime/size
    stamp) and `resolvedWorkflowSources`/`sourceState` payload fields; Test run and placement
    on file levels; the router gate needed no change (`showsJoinedChildRun`). Four refusal
    tests flipped (`FileChildDefinition`, `InlineProjectionService`, `InlineRunModeFrames`,
    `joinedChildRunFrames.integration`).
  - Carried into round 26 (confirmed by reading the code unless marked):
    - **Important: an edit below a file level is lost.** `commitInlineWrapper`
      (`WorkflowOrchestrator.ts` ~4746) runs `carryResolvedWorkflow(existing, minted)`, and
      `carryStep` (`ResolvedWorkflowSnapshot.ts` ~61) puts the whole recorded snapshot back on
      a file wrapper whose `workflow` is unchanged. The re-apply after it only covers a target
      that is itself a file, so editing inline wrapper B inside file wrapper A's copy (path
      `[A, B]`) writes A's old copy, bumps the revision and reports success. Same shape at any
      depth (file → inline → inline, file → file → inline). Untested.
    - Script fallback: see Decisions, round 25 (removed in round 26).
    - Dashboard host (24a): `InlineTestRunLauncher.chainOptions` and
      `InlineProjectionService.fileReferencePathOf` duplicate the gone-worktree mapping
      (`snapshotSourceCandidates(...).find(existsSync)`, sync fs on the frame-read path) and
      disagree on `trustIdentityPath` once the worktree is gone (Test run keeps the recorded
      `sourcePath`, the frame uses the mapped one); PLAUSIBLE: a Test run's `ancestorPaths`
      holds only the last file level, not intermediate ones; PLAUSIBLE: a Test run's file level
      gets `hostVars: {}`/`settingsDefaults: {}` rather than the attempt's recorded inputs
      (check §7.2); `ResolvedWorkflowSourceCheck` stats and hashes any `sourcePath` a run file
      names (imported runs) with no size cap or root restriction, and its cache is unbounded;
      casts (`commit.authored as … & { trustedExternalRoots?: unknown }` twice with `void
_roots`, `as PromptFile & { _runtime?: unknown }`, `root as WorkingFile`,
      `.steps[0] as SubWorkflowStep`).
    - Launch path (minor): a promotion or late join that preflight then rejects
      (`accepted: false`, e.g. WORKTREE_COLLISION) has already recorded its snapshot, so the
      later sequential run reuses a read taken at rejection; a batch `record` that throws
      fails every pending member with one message (untested); `entry.pendingSnapshot!`
      assertions; `loadFromMemoryOrThrow` accepts `PromptFile | undefined` and throws at
      runtime, so the union no longer stops an unseeded inline load at compile time.
    - Carry (minor, PLAUSIBLE): the id match after positional re-keying can still hand one
      wrapper's snapshot to another when both name the same file; the reorder test's authored
      steps carry no ids, so only the ref fallback is exercised.
    - `PromptQueue.adoptDiskDefinition` replaces the root with disk's on every checked
      definition-mutation conflict, not only the forced-override retry; no test that a
      memory-only root key survives an unrelated conflict. `warnedRebuilds` is module-level
      and never cleared (bounded by drift; nit).
    - Docs left for 24b/24d: `docs/workflows/sub-workflow-steps.md` ~917 "a child that runs a
      workflow file has no Test run"; the CHANGELOG's dashboard sentence says "joined inline
      child".

- **Round 26 (reviewed 2026-12-04): round 25 fixes, the webview (24b) and legacy cleanup
  (24c).** Four commits, one per step; 24c (codex) hit Codex's usage limit mid-way, and a
  follow-up step Nathan added (claude `opus`) finished and committed it. `npm test` green
  (extension 10621, ui 5672, packaging). Diffs reviewed by two independent subagent passes;
  the important finding was confirmed by a failing test. The `committed` end-condition preset
  was relied on for every step.
  - `1a36f5552` (26-fix1): one carry path for a server-built edit below a file level
    (`carryEditedWorkflow`; the re-apply special case is gone), tested file → inline, file →
    inline → inline, file → file → inline; same-file duplicates drop rather than swap; the
    script fallback is removed with its docs and CHANGELOG lines, and a file child resolves
    scripts exactly as the same file run top-level.
  - `cb673f528` (26-fix2): `snapshotReferenceBase` maps a gone worktree once (async) for frame
    and Test run, mapped path as trust identity; Test-run `ancestorPaths` hold every file level
    (reproduced); Test-run host vars pinned to §7.2 with a comment; `ResolvedWorkflowSourceCheck`
    confined to checkout roots, 1 MiB cap, 256-entry LRU; casts removed; admission records a
    snapshot only once accepted; a throwing batch record settles each member under its own
    `onFail`; `loadFromMemoryOrThrow` typed by the source union; `adoptDiskDefinition` scoped to
    the forced-override retry (memory-only root loss reproduced); `warnedRebuilds` bounded.
  - `ae5aab17b` (24b): copy notice, `CHANGED`/`MISSING` banners and the file variant of the
    parent-continued note; step count and source marker on wrapper rows, the `finalStep` footer
    and summary cards; Test run on file frames; trusted roots read-only; docs and CHANGELOG
    edited in place.
  - `8a2e1dca7` (24c): every self-contained child is legacy display-only (`selfContained`,
    own-execution brand, own-file fallbacks, `joinsInlineChildren`, bundle `RUNTIME`
    export/import and the self-contained publish path deleted); the scanner reads `run.json`
    only; `isReferencedAsPriorContext` walks nested bodies and snapshots; export skips legacy
    children with a warning; `assertNoChildRunCopies`; `ChildRunOwnFileGuard.test.ts` (the §8
    invariant, line-regex only, so a backstop rather than proof).
  - Fixed in this review: `24e6e0947`, a server-built edit of a file wrapper whose file a
    sibling also names was dropped by the duplicate guard on the live queue's second carry
    (`PromptQueue.replaceStepInOperation`); the guard now accepts a snapshot this process
    built. Failing test first.
  - Carried into round 27 (confirmed by reading the code unless marked):
    - **Duplicate same-file wrappers lose their copies on any definition-mode edit of their
      body**, not only a reorder: authored levels arrive without ids, so renaming an unrelated
      step drops both snapshots and the follow-ups in them (`ResolvedWorkflowSnapshot.ts`
      duplicate guard). See Decisions, round 26.
    - Source check: a source outside the checkout roots, or over 1 MiB, reports `MISSING`, so
      the dashboard says the file is gone when it is not checked; file members of a `parallel`
      group get no source marker (`readResolvedWorkflowSources` keys only `steps` and
      `finalStep`); `InlineTestRunLauncher.chainOptions` materializes the chain twice and its
      fallback omits `sourceCheckoutRoot`.
    - Webview: a legacy file frame (`fileChild` without `sourcePath`) shows the copy notice
      (naming the step label) and the trusted-roots copy text; Test run is keyed on
      `sourcePath` being present, which `sourceFieldsOf` also drops when the check throws
      (PLAUSIBLE); `FILE_WORKFLOW_TEXT` lives in the webview's `constants.ts` instead of
      `DashboardConstants.ts` beside its siblings; hand pluralization; `inlineFrames[length-1]`
      instead of `topInlineFrame`; `fileSourceMarker()` computed twice.
    - 24c: importing a bundle child with neither `CHILD_STATE` nor `RUNTIME` (truncated or
      corrupt) now drops it with only a log line, not an import warning; `append_step` on a
      legacy child says "Cannot edit"; the scanner skips a joined child whose `run.json`
      can't be parsed before reading its manifest, so a RUNNING manifest no longer blocks
      trashing the parent (PLAUSIBLE; it used to fail closed); `claimStep` on a child now
      rebuilds the joined chain (extra I/O); stale comments (`mcp-server.ts` ~3133,
      `ChildRunRowReader.ts` ~308/318); a one-element `dirs` loop in `RunDefinitionAnchor`.
    - Minor: no "rejected promotion records nothing" test (late join has one); literal
      `"trustedExternalRoots" in` (`InlineProjection.ts` ~287, ~300) and `"definitionSeed" in`
      checks; inline `import("…")` type expressions; two tests reach their real limits (1 MiB
      file, 256 rebuilds) instead of shrinking them; `carryResolvedWorkflows` is test-only now.
    - CHANGELOG `[Unreleased]` line ~38 still says a file child "keeps its own run file" (24d).

- **Round 27 (reviewed 2026-12-04): round 26 fixes, 24d and the phase 6 docs.** Three
  commits, one per step, all on claude `sonnet`. `npm test` green (extension 10631, ui 5680,
  packaging). Diffs reviewed by two independent subagent passes. The `committed`
  end-condition preset was relied on for every step.
  - `b1e566ec7` (27-fix1): a definition-mode commit carries the frame session's stable step
    ids (`toIdentifiedInlineDefinition`, `commitInlineWrapper(…, identified)`,
    `carryEditedWorkflow(…, { trustIds })`, `retainOwnLevelIdentities`), so same-file
    duplicates keep their own copies on a first edit or reorder; without session ids the guard
    still drops. Bundle import reports a skipped legacy or damaged child as an import warning
    (additive `warnings`); legacy refusals name the real action (`ChildRunStore.assertJoined`,
    also used by `claimStep`); the scanner fails closed on an unreadable `run.json` with an
    active manifest; rejected `parallelWithCurrent` promotion test; nits. Deferred: the 1 MiB
    source-check test still writes a real 1 MiB file.
  - `2111f547a` (27-fix2): `UNCHECKED` source state (outside the checkout roots, over the cap,
    no roots) with no marker or banner; an explicit `fileCopy` frame flag gates the copy notice,
    banners, trusted-roots text and file Test run; the Test-run chain is materialized once;
    `FILE_WORKFLOW_TEXT` in `DashboardConstants.ts`. Parallel members needed no change: a run
    file keeps group members in the flat `steps` list under their own `stepId` (pinned by tests
    host and webview), so the round 26 finding was wrong.
  - `9a959b130` (24d + phase 6 docs): `[Unreleased]` sub-workflow entries collapsed into
    user-facing Added entries (released sections unchanged, no non-sub-workflow entry lost);
    `docs/workflows/sub-workflow-steps.md`, `docs/cli/ctrlyoke.md`,
    `docs/reference/mcp-tools.md` swept; `CONTRIBUTING.md` says a migration must recurse into
    inline bodies and `resolvedWorkflow.definition` itself (`FormatMigrations` does not; both
    chains are step-shape-neutral today). Dead-method run over the phase 5 files reports only
    `ResolvedWorkflowSourceCheck.clear` (test-only).
  - Fixed in this review: `22c68b0ea`, the CLI `--child` help and the MCP `run` description
    still said "joined inline child".
  - Carried into round 28 (confirmed by reading the code unless marked):
    - **Swap on a second commit in the same frame session.** `adoptCommitted`
      (`InlineProjectionService.ts` ~495) rebuilds the session from id-less `authored`, so
      positional ids return; after a reorder of two same-file duplicates, the next edit sends
      ids that now name the other duplicate and `trustIds` skips the guard, swapping the copies
      (and follow-ups). The round 27 tests make one commit per session, so they miss it.
    - **Trusted ids nobody vouched for.** `trustIds` flows into every nested
      `carryStep`/`carryDefinition`, while `retainOwnLevelIdentities` vouches only for the
      edited level; ids minted afterwards by `withInlineIdentities` (`WorkflowOrchestrator.ts`
      ~4738) can reuse a deleted step's id (delete a same-file duplicate, insert a new one: it
      inherits the deleted copy), and nested bodies edited through the step editor get minted
      positional ids that are trusted (PLAUSIBLE that a client reaches the nested case).
    - **The joined-child commit path still drops duplicates.** `commitFrame` →
      `childDefinitionWithWrapper` → `commitInlineChildDefinition` →
      `ChildDefinitionTransaction` → `transformDefinitionReplacement` → `carryResolvedWorkflow`
      with neither `editedPath` nor `trustIds`. Related (PLAUSIBLE): editing a pending file
      wrapper's body inside a running joined child restores the recorded snapshot on disk while
      the frame adopts the edit, so the UI shows a change disk lacks.
    - The `ResolvedWorkflowSnapshot` trust test gives each supplied copy the matched step's
      hash, so it would pass if carry kept the client's copy.
    - **Scanner has no escape hatch.** A child whose `run.json` is corrupt and whose manifest
      says RUNNING/PAUSED (e.g. after a crash) blocks trashing its parent forever ("Stop it
      before deleting" is impossible) and retention keeps the run forever. See Decisions.
    - Source check (PLAUSIBLE): `skipped` is sticky across candidates, so a recorded path
      outside the roots whose mapped candidate is inside them but gone reports `UNCHECKED`, not
      `MISSING`. Legacy file frames now show the "parent's roots" text (impact nil after phase
      6).
    - CHANGELOG: the attention badge, the child View N changes dialog behaviour and `$parent:`
      preview scoping for a viewed child lost their entries in the rewrite.

- **Round 28 (reviewed 2026-12-04): round 27 fixes and the phase 6 code.** Three step
  commits plus a follow-up: 28-phase6 (codex) committed and then hit Codex's usage limit
  before its summary, and a step Nathan added (claude `opus`) verified it and removed a
  committed scratch file. `npm test` green (extension 10625, ui 5675, packaging). Diffs
  reviewed by two independent subagent passes, with the important finding confirmed by
  reading the code. The `committed` end-condition preset was relied on for every step.
  - `27857690d` (28-fix1): `adoptCommitted` re-projects the identified definition, so a
    second commit in one frame session keeps the identities it committed (reorder → rename
    and reorder → reorder back tested); the no-op check compares topology; trust is limited
    to ids `retainOwnLevelIdentities` kept at the edited level (`retainedIds`, captured before
    `withInlineIdentities` mints), so delete-then-insert and three-duplicate cases hit the
    guard; the joined-child commit path carries the edited wrapper through the shared
    `replaceEditedInlineWrapper`; a pending file wrapper's body edit inside a running joined
    child now lands on disk; the trust test supplies distinct hashes.
  - `65327f382` (28-fix2): the scanner's escape hatch reuses `readWorkflowLockInspectionAtPath`
    and `isActiveLock` and also requires the lock to name the scanned run; a trash test shows
    a stale corrupt child's parent can be trashed. The source check's "sticky `skipped`" did
    not reproduce: `mapExecutionPathToSourceCheckout` maps only paths inside the execution
    root, which is always a checked root, so the case was unreachable; the restated rule and
    its test are harmless. The source cap is a `protected readonly maxBytes`. CHANGELOG entries
    restored (the attention badge sits beside a workflow's state in the list, so that wording
    stayed).
  - `1bb7b6873` (28-phase6) and `5c77e6722`: the legacy display branch is deleted (an
    unreadable child is skipped with a warning when listed and refused when addressed; tests
    for both; empty allow-list in `ChildRunOwnFileGuard.test.ts`; `fileCopy` folded into
    `fileChild`, which is now set exactly when a recorded copy exists). Dead methods deleted:
    `carryResolvedWorkflows`, `updateFinalStepAtRun`, `deleteStepsAtRun`,
    `ResolvedWorkflowSourceCheck.clear`, `parseMarkdownPromptFile`, `PromptQueue.getCurrentPrompt`
    and `updatePrompt`, both `uninstallCustomTemplate`, `inlineProjectionBaseWorkflowKey`,
    `isWorkspaceFolderRequired`, `InlineProjectionService.baseWorkflowKey`,
    `HistorySearchService.enqueueWorkspaceRefresh`, `recoverInterruptedRun`,
    `getLastSettingsDefaults`, `RunHistoryCache.clear`,
    `findCurrentResidentInstanceForRunAddress`, `resolveLatestFinalStepAttempts`,
    `clearRunHistoryCache`; test seams and false positives kept. `parentLineage` has no writer
    or reader and the catalog filter was already gone. `INLINE_WORKFLOW_PROJECTION_DESIGN.md`
    updated (started wrapper edited through its child; Test-run children stored under the
    Test run). No removed name has a remaining caller (checked by grep, including the webview).
  - Spec body updated in this review: Status, "Every child is joined", "Refused on any child",
    the file-children list, "Bundles, trash, retention" and Phases item 6 no longer describe a
    legacy display branch.
  - Carried into round 29 (confirmed by reading the code unless marked):
    - **Untouched nested duplicates lose their copies on any edit at their level.** At the
      edited level a sibling inline wrapper is carried with no `retainedIds`; its body is a
      clone from the session, so inside it each same-file duplicate's supplied snapshot is
      neither the recorded object nor server-built, and the guard deletes both
      (`ResolvedWorkflowSnapshot.ts` `carryDefinition` ~204-222). Renaming a prompt beside an
      inline wrapper holding two `same.yaml` steps drops both copies and their follow-ups.
      Round 27 carried these by trusting nested ids, which round 28 rightly removed. See
      Decisions, round 28.
    - **The joined-child commit path drops nested duplicates in sibling steps** for the same
      reason: `childDefinitionOf` sends the whole child definition rebuilt from a session
      reloaded from disk, so no object is the one the transaction reads (also when the frame is
      the child itself, e.g. renaming a pending prompt in it).
    - Scanner (PLAUSIBLE): a readable `run.json` that is not running or paused beside a
      RUNNING/PAUSED manifest (a crash between the two writes) still blocks trash and
      retention forever with no lock check, and a test pins that. See Decisions, round 28.
    - `ResolvedWorkflowSnapshot`: the `serverBuiltDefinitions` early return trusts a body for
      the object's lifetime (needs a comment that such bodies are immutable, PLAUSIBLE);
      `WorkflowOrchestrator.ts` ~4731 repeats the mint-then-carry pair that
      `replaceEditedInlineWrapper` single-sources; a redundant `editedPath === undefined` at
      ~205.
    - Phase 6 leftovers: tests and helpers still named or commented "legacy"
      (`WorkflowExecutor.test.ts` `writeChildRunFile` `options.legacy` ~8061/8418,
      `RunDefinitionAnchor.test.ts` ~289, `ActiveDescendantScanner.test.ts` ~80/130,
      `HistoryTrashRepository.test.ts` ~364, `childRunTree.ts` `writeChildRunFixture`); stale
      source comments (`RunViewPublisher.ts` ~401/~1025, `RunFileReader.ts` ~15,
      `ChildDefinitionBuilder.ts` ~102, `HarnessIntegration.ts` ~104, `WorkflowInstance.ts`
      ~1793, `InlineProjectionService.ts` ~1922, `orchestration.instructions.md` ~40);
      unused parameters (`assertDefinitionActionAllowed`'s `_workspaceRoot` and its 7 call
      sites, `updateChildFinalStep`'s `_allowInterrupted`, `findActiveDescendant`'s
      `lockOptions`); a dead `slot1Hidden` (always `false` from `useInlineTestRunControls`, so
      `Header.tsx`'s branch is dead); `WorkflowPaths.childRunFilePath`/`runAddressFilePath`
      have test-only callers.
    - `ChildRunRowReader` warns on every listing for an unreadable child (uncached), spamming
      the log during polls and for a child not yet published (PLAUSIBLE);
      `OutputHistoryManager.repairWorkingFileTokenTotals` lost its early return and now takes
      the file lock before `readState` throws (PLAUSIBLE).

- **Round 29 (reviewed 2026-12-04): round 28 fixes.** One of two steps landed.
  - `972759f22` (29-fix1, claude `sonnet`): `carryDefinition` keeps the recorded object when
    the client's step deep-equals it through `stableStringify` (the definition-hash canonical
    form), so unchanged sibling wrappers and a joined child's rebuilt-from-disk steps keep
    their duplicate copies; both bugs reproduced first (service, unit and four joined-child
    variants). `mintAndCarryEditedWrapper` in `InlineProjection.ts` single-sources the
    mint-then-carry pair; the immutability comment and the redundant check are done. The
    comparison includes `_runtime` (see Decisions, round 29).
  - 29-cleanup (antigravity) did nothing: its prompt cited the 82-file commit `1bb7b6873` as a
    commit reference, the expanded diff (~190k characters) sat before the instruction, and the
    agent saw only the diff and asked what to do. Its `committed` end condition passed on a
    clean tree. Filed as `dev/bugs/backlog/large-commit-reference-hides-antigravity-instruction.md`;
    the whole item list is re-queued in round 30 with no commit references.

- **Round 30 (reviewed 2026-12-04): cleanup and the closing audit.** The antigravity cleanup
  step (30-cleanup) wrote its failing tests and part of the fix, then failed while polling
  background commands headless; a claude `sonnet` step finished it. The three audits ran
  read-only (A and B on claude `sonnet`, C on antigravity `gemini-4-neon-medium`). `npm test`
  green after the round (extension 10632, ui 5675, packaging). The `committed` preset was
  relied on for the cleanup steps.
  - `b746396bc`: `ActiveDescendantScanner` judges a child by the root lock whenever the
    manifest says RUNNING/PAUSED and `run.json` is unreadable or not itself running/paused
    (`manifestOnly`; round 28 decision), `lockOptions` dropped; `ChildRunRowReader` warns once
    per directory and state stamp; the token repair returns before the lock when `run.json` is
    missing; `childRunFilePath`/`runAddressFilePath` moved into the `childRunTree` test helper;
    `_workspaceRoot`, `_allowInterrupted` and `slot1Hidden` removed; stale legacy wording gone
    from tests, comments and `orchestration.instructions.md`. Reviewed against the diff.
  - Audit verdicts: nothing in the code contradicts the spec. Confirmed in this review:
    - **GAP:** §6's banner ("This run uses its own copy of <file>, read <loadedAt>") never
      shows `loadedAt`; `FILE_WORKFLOW_TEXT.CHANGED`/`MISSING` take no time and no frame
      carries it.
    - **CONTRADICTED (docs only), fixed in this review (`838902f71`):** the sub-workflow docs
      and CHANGELOG still said a group member waiting for a slot re-reads its file (the code
      launches from the preflight copy, §3.2); `extension.instructions.md` still said MCP
      mutations require an inline descendant (§7.5 lets them reach file children).
    - **UNTESTED:** a waiting group member keeps its preflight copy; an outside edit of a
      nested snapshot makes the root `CHANGED_OUTSIDE` / child untrusted (§2.7); a launch
      record with the same `sourcePath` and a different `sourceHash` orphans (§4.3); a started
      wrapper with real `_runtime` beside an edited sibling in a nested body (round 29
      decision); `continue --child --headless` stays per-invocation (round 24 decision);
      `history show --json` omits `resolvedWorkflow`; MCP `append/edit/remove/reorder` on a
      file child, own execution and from an ancestor (§7.5); bundle export/import of a file
      child's snapshot with a portable `sourcePath` (§7.6).
    - Not a gap: the recorder already refuses on a pending rewind
      (`ChildSnapshotRecorder.ts` ~172); audit B could not find its test, and round 31 adds
      one only if it is missing.
    - `McpServer.resolveMutationRun` is now a pass-through to `resolveSelectedRun`.

- **Round 31 (reviewed 2026-12-04): the audit's tests; the banner gap is still open.** All
  three commits are tests plus one inlining; each step left a clean tree (no `committed`
  preset could be attached, see round 31 orchestration).
  - 31-banner (antigravity `claude-sonnet-5-5-high`) failed with no output: antigravity's
    third-party 5-hour quota was spent. Nathan's follow-up step ("see `$previous` … continue")
    resolved `$previous` to the last step that _produced output_, audit C, so it did audit C's
    CLI/MCP/bundle items instead (`8c7995e16`). The banner (`loadedAt`) was never touched and
    is re-queued in round 32.
  - `4d3d2f94f` (31-core-tests, claude `sonnet`): a width-held file member runs its group
    preflight copy (integration, §3.2); outside edits of a top-level and a final-step snapshot
    read `CHANGED_OUTSIDE` and leave a joined child untrusted (§2.7); same `sourcePath` with a
    different `sourceHash` orphans (§4.3); a started wrapper's copy survives an edited pending
    sibling (round 29 decision); the recorder refuses on a draft or pending rewind and writes
    nothing.
  - `8c7995e16` and `2fda6dca7` (31-cli-tests, antigravity `gemini-4-neon-high`, overlapping):
    MCP `append/edit/remove/reorder` on a file child, own execution and via `run.child`, land in
    the root's recorded copy and leave the source file byte-identical (§7.5); `history show
    --json` (and `--summary`/`--events`) never serialize `resolvedWorkflow`; `continue --child
    --headless --json` stays in memory (round 24 decision); a continuable bundle round trip
    keeps a file child's snapshot with a portable `sourcePath` and never bundles the source
    file (§7.6, in both `RunBundleExporter.test.ts` and `RunBundleChildren.test.ts`, which
    overlap but are kept); `resolveMutationRun` inlined in `src/mcp-server.ts`.
  - Review: `npm test` failed two `McpServer` `--tool` CLI cases (not round work). Main's
    settings format 3 had stamped the developer's `~/.ctrlyoke/settings.json`, and the MCP
    server never put `Log` in CLI mode, so a dev build printed the resulting WARN on stdout
    ahead of the tool's JSON (the stdio protocol stream was exposed the same way). Fixed in
    `463999df8` (`Log.initializeStdioCli` in `bootstrapMcpProcess`, a regression test with an
    isolated `HOME` that fails without the fix). Extension 10650, ui 5675, packaging green
    otherwise.

- **Round 32 (reviewed 2026-12-05): the banner read time.** One step (claude `sonnet`,
  headless) committed and left a clean tree. `npm test` green on review (extension 10653,
  ui 5676, packaging).
  - `87abaf21f` (32-banner): `InlineProjectionViewFrame.loadedAt` (additive, set exactly with
    `sourcePath`) comes from the recorded snapshot through `FrameFileSource`;
    `FILE_WORKFLOW_TEXT.COPY(file, readAt?)` says when the run read the file (formatted with
    the existing `formatTimestamp`, clause omitted without a time); `CHANGED`/`MISSING` take
    the note's §6 "next run of the workflow reads the file again" wording. Covered by the
    joined-child frame integration test and a Vitest case for both the shown and absent
    time. No doc quotes the notice text. Reviewed against the diff; nothing deferred.
- **Complete (2026-12-05).** The round 30 closing audit checked the whole spec against the
  code requirement by requirement; its one functional gap (the read time) landed in round 32
  and its untested items were pinned in round 31. Nothing else changed since that audit
  besides tests and the banner, so it stands as the final audit. The spec and the phase 5
  design note move to `dev/implemented/`. Open follow-up outside this spec:
  `dev/bugs/backlog/large-commit-reference-hides-antigravity-instruction.md`.

### Next

Nothing. The spec is complete.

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
- **Design note questions, decided by the orchestrator (2026-12-02; Nathan may overrule):**
  - Q1: a launcher-owned child's `QueueState` has `workflowKey`/`runRef` undefined and
    `childRun: ChildRunAddress`; `WorkflowInstance.getRunAddress()` is the single accessor.
  - Q2: direct child actions (continue, append, edit, Re-run from dashboard or CLI) are
    refused with one typed `ChildRunDirectActionError` until phase 4. D6 re-entry and MCP
    mutations from the child's own execution keep working.
  - Q3: interim child view = the RUN view address with an internal read-only `child`,
    removed in phase 3.
  - Q4: D4b child worktree branch `ctrlyoke/<childName>/<rootRunRef>-c<hash12>` as proposed.
  - Q5: lifetime usage and workspace stats fold children into the root run and lineage.
  - Q6: round 3 hides any lineage descriptor that still has `parentLineage` from the catalog
    (one filter in `RecentWorkflowCatalog`, removed in phase 6), so old dev child lineages
    stay hidden as the spec says.
- **`ChildRunAddress.path` is renamed `child`** (round 2a) so it is the narrowed `RunAddress`.
- **Round 2 judgment calls, accepted:**
  - Stale reclaim stops every active (non-`PAUSED`) child in the reclaimed run's tree, not
    only those listed in `executingChildren`.
  - A targeted stop request with no `stopChild` handler is logged and dropped, not widened to
    a tree stop. Round 4 (5a) implements `stopChild` in `WorkflowInstance`, so the case
    disappears.
  - Usage folding sums tokens and cost only. A child's duration and step count are not added
    to the root's: the child runs inside the parent step's wall clock.
  - `WorkflowOrchestrator.isRunInFlight` still takes a `WorkflowRunAddress`; widening it waits
    for `findInstanceForRunAddress` (round 3a).
- **Settlement `child` is a `ChildRunPathEntry`.** Round 2c added `SubWorkflowOutput.child` as a
  `ChildRunPath`; design note §3 specifies one entry relative to the recording run. Round 3a
  narrows it to `ChildRunPathEntry` (unreleased, nothing writes it yet).
- **Observed harness usage must keep counting children (round 4, 5b).** Today
  `OutputHistoryManager.feedUsageStores` parses the manifest path with the three-level
  `parseRunArtifactPath`, so a relocated child's finalize feeds nothing, and
  `ObservedHarnessUsageStore` receives only the root manifest's `tokenTotals`. Child lineages
  used to feed it as runs of their own. After relocation a child's finalize must re-feed its
  root (tree-aware parse), and the observed store must receive the tree's totals.
- **`_runtime.childWorkflowKey`/`childRunRef` are declared in `schemas/workflow-schema.json`**
  (the `_runtime` definition, which feeds the generated `SchemaDescriptions.ts`). `childRun`/`childRunsByPass`
  were added there in round 3 (additive, no bump); removing the old two (round 5 deletions) is unreleased-only, so it needs no migration.
- **Windows path length: short level-1 segments (Nathan, 2026-12-02).** A UUID `stepId`
  segment is shortened to its first 12 hex digits with the dashes removed (e.g.
  `3f9c2a1b7d4e`), so a level costs ~24 characters (`children/<12hex>/<n>/`) instead of ~49.
  Deeper levels already use short positional ids (`p3`, `p3.2`), `final-<pass>` is unchanged,
  and `children` keeps its readable name. One helper (`childRunSegmentOfStep(step)` or
  equivalent in `ChildRunSelector.ts`) maps a step to its segment; readers find a segment's
  step by comparing that helper's result, never `stepId === segment`. If two steps in one run
  share a 12-hex prefix (≈2⁻⁴⁸ per pair) the formatter refuses with a typed error rather than
  aliasing. Temp-file stems already use the 16-hex path hash. Still unverified on Windows past
  `MAX_PATH`, but three levels now stay well under 260 in user mode.
- **Round 4 judgment calls, accepted (2026-12-03):**
  - `subWorkflowRuns` became a flat list in 4d; the tree with `subWorkflowRuns?` nesting
    lands in round 5 (5c). Each entry's `child` is the selector relative to the top-level
    run, so it pastes into `--child`. `stepId` beside it stays (useful for CI scripts that
    know their step ids), documented.
  - A child launch requires the root run's manifest (it supplies the root `runId`). The
    root is promoted, manifest included, before any step runs, so this only refuses a root
    whose manifest is corrupt.
  - Children's lease and managed-worktree identity is `runExecutionIdentity` (root key,
    `<rootRunRef>-c<hash12(child path)>`). It is an identity, not a `RunRef` that resolves
    to a run: it must never be passed to anything that opens a run by ref.
  - **Attempt numbers are never reused.** A new attempt is `1 + max(attempts on disk,
attempts named by the parent run's settlements and `_runtime` records for that
segment)`, so deleting the newest attempt can't make a later settlement look already
    recorded (5b).
  - The own-execution origin must not be forgeable from parsed JSON or inherited by
    spreading: brand it with a module-private symbol (or keep the `WeakSet`, which a
    copy can't carry) (5a).
- **Round 5 lessons (orchestration, 2026-12-03):** headless codex steps given a broad
  multi-area scope either bail (5d) or drift to stale work (5b). Broad deletions and
  cross-module work go to claude-cli; codex gets narrow, file-bounded steps.
- **Deeper `subWorkflowRuns` entries keep `stepId`** as the positional id (`p2`), which is the
  step's real id at that level; `ci.md`'s grandchild example is correct.
- **Old dev child lineages are now visible (round 6, overrides Q6; Nathan may overrule).**
  6b removed `parentLineage` from the descriptor type and the catalog, so lineages left over
  from before relocation show up as ordinary top-level rows instead of staying hidden. They
  are development data only and can be deleted from the dropdown. Hiding them would mean
  keeping a dead descriptor field and a catalog filter until phase 6. So "they appear as
  ordinary hidden lineages" in "Bundles, trash, retention" now reads "ordinary lineages".
- **A fresh parent re-run starts with no `finalStep` runtime** (6a). A re-run gets a new
  `runRef` and its own `children/`, so pass numbering and attempts restart cleanly.
- **Phase 3 design note questions, decided by the orchestrator (2026-12-03; Nathan may
  overrule).** All take the note's recommendation: Q1 the default attempt is the recorded
  one (no record: definition view); Q2 `finalStep` defaults to the latest pass with a picker,
  the CLI still requires a pass; Q3 file children open in run mode only before phase 5; Q4
  **Edit in a new run** reuses the newest unstarted run only when its wrapper's authored
  definition equals the one on screen, else seeds from the viewed run; Q5 deleting an attempt
  is permanent with confirmation; Q6 Test run is allowed on a started wrapper (removes
  `InlineTestRunLauncher`'s refusal); Q7 row totals are per attempt including descendants;
  Q8 "View N changes" counts the attempt's own steps; Q9 "+N follow-ups" is defined in phase
  4; Q10 the follow-up composer is shown disabled in run mode; Q11 "awaiting input" uses the
  awaiting-input hook when installed plus pending approvals, without changing hook
  installation. The spec body above was amended to match.
- **Round 8 lessons (orchestration, 2026-12-03):** codex steps on `gpt-6.1-terra` bailed with
  no changes on two well-bounded tasks (8a, 8f), after "time constraints" reasoning. Codex
  prompts now say outright that there is no time limit and that a partial or empty result is
  a failure, and codex gets new-module or file-bounded host work only.
- **A live child is stopped from its run-mode frame (round 9).** The header Stop in a run-mode
  frame bound to the live child stops that child (through the root instance's `stopChild`
  with the frame's child path), not the parent; the Test-run Stop keeps acting on the Test
  run. This is what §2.4 and the docs already promise.
- **A run-mode step list stays interactive.** Read-only in run mode means no edit affordances,
  not a dimmed, click-dead list: selecting a step (read-only editor), **Open run →** and
  scrolling work. The dim-and-block treatment stays for deleted and system lineages.
- **A stop naming the recorded attempt latches (round 9).** Between a step settling attempt N
  and its relaunch attaching N+1, the record still names N, so a late Stop aimed at N stops
  N+1. Accepted: a stop the user just pressed on that step should not be lost, and nothing
  retries a workflow step automatically today.
- **Row data is read only when the shown run has children (round 10).** A run with no
  `children/` gets no row watch and no timeline read; settlements are streamed, never read
  whole, because a parent's `events.jsonl` can be hundreds of MB. The UI must allow
  `worktree`, `failureMessage` and `summaryLine` to be absent while a child runs.
- **No activity line on child rows (round 10).** The step headers' live activity comes from
  the in-process output stream (`liveActivityEntries`); nothing persists it, so a row would
  have to tail the child's `events.jsonl` on every publish. A running row shows the current
  step's label and status instead; **Open →** shows the live activity. "Dashboard" above
  (once "current step and its activity line") now says the current step only.
- **Child status rows need a live root (round 10).** In `ctrlyoke status` / `global_status`,
  descendants are reported only under a root row that is itself reported. A running or
  pausing descendant needs the root's live runner lock to cover it (the union of the lock's
  `executingChildren` and the walk); a paused descendant is reported when the root is paused
  or its lock is live. A crashed root's leftovers are not reported as active.
- **Settlement status row kept when no child row came (round 10).** The parent's
  `SUB_WORKFLOW_SETTLED` line is replaced only by a child row that actually arrived for it, so
  an outcome never disappears when the row is missing (deleted attempt, unreadable child).
- **Orchestration: codex quota (round 11).** When codex-cli's 5-hour window is past the
  warning level, GPT steps run on copilot-cli with the same model.
- **Child undo and changes, accepted deviations (round 11, 11e).** Undo, redo,
  `LOAD_CHILD_RUN_CHANGES` and snapshot content are served in a run-mode frame for the shown
  run and any descendant of it (grandchild rows need it; the root and siblings stay refused).
  When the root run was imported, every child attempt's changes are read-only: a child's
  timeline sequence can't be compared with the root's import boundary. Conservative; the UI
  pre-disables it in round 12.
- **Row eviction scope (round 11, 11b).** A run's row caches are kept while any client shows
  that run, a run inside it, or (from round 12) a run containing it; a client reloading the
  run it already shows keeps them.
- **Runs of this step, accepted deviations (round 12, 12c).** The button reads **Runs** and
  shows `(N)` only once the count is known (from the rows or an opened list), so a step row
  never costs a scan on mount. It appears only when the step has a recorded child, or at
  level 1 when the lineage has other runs. "Other runs" scans at most 200 runs (or
  `runs.maxRuns` if lower). Deleting an attempt is also refused while that attempt or any
  descendant is running or paused by its manifest, since a paused child is resumable.
- **The summary card's View run → stays (round 13).** `InlineWorkflowSummaryCard`'s **View
  run →** on a started step now opens the merged view through `OPEN_INLINE_ADDRESS`; it is a
  drill-down, not the deleted link to a child lineage, so the §6 deletion is satisfied.
- **Busy events for awaiting-input attention (round 13; Nathan may overrule).** Q11 said
  "without changing hook installation", but on default settings nothing then clears the
  awaiting-input state after a permission prompt. When the plan installs an awaiting-input
  source, it also installs that harness's busy events (`preToolUse`, `userPromptSubmit`,
  where the harness has them) as install-only: delivered to the attention fold, never
  emitted as notifications. The state also clears when the child leaves `RUNNING`.
- **A failed child's retired attention lasts until the root's next execution or terminal
  state (round 12).** A later attempt at the same path in the same root execution does not
  clear it. Accepted as the spec words it.
- **Phase 4 design note review (round 14, orchestrator; Nathan may overrule).** The note
  stands, with these corrections, which step 14a applies to the note before any phase 4 code:
  - **Stable step and group ids are required.** `withPositionalStepIds` and
    `projectInlineDefinition` renumber from the current topology, and `parallelWithCurrent`
    promotes a running step into a new group (`p3` becomes `p3.1`, the group becomes
    `inline-k`), orphaning its runtime key and `activeParallelGroup`. Decided: persist each
    step's id and each group's id in the run file's inline bodies (run-file only, stripped by
    Save, Save As, Extract and `seedNewRun` like `resolvedWorkflow`), so ids commit atomically
    with the definition. A new step gets the next unused id, never a recomputed one. The
    alternative, an id list in `run.json`, cannot commit atomically with the root write. 14a
    may reverse this only with a concrete blocker, documented.
  - **File children keep the phase 2 self-contained layout until phase 5.** Phase 4 converts
    inline children only; the self-contained reader is live code, not legacy, until then, and
    the 16c "no child `workflow.ctrlyoke.json`" invariant waits for phase 5.
  - **Recorded settings defaults overwrite their keys** in the rebuild: `populateSettingsDefaults`
    returns a merged `toolPermissions` for a partial authored object, so "only where
    undefined" loses settings-sourced tool rules.
  - **Rebuilding for execution requires `anchor.launchContextHash`.** An anchor without one is
    untrusted for execution (`verifyLaunchContextAnchor` trusts it today).
  - **Record a wrapper body hash at launch** to know "unchanged since launch"; a built-hash
    mismatch is a logged warning, not permanent untrust (a later builder may legitimately
    differ; version the builder).
  - **A child timeline commits a definition snapshot only when the child's built definition
    changes**, not on every root revision; `RunOutputResolver`'s hard-coded initial revision
    1 must follow.
  - **`isRunInFlight`, undo's in-flight refusal and status count a lock's
    `executingChildren`**, so a direct-continued child under an idle root reads as executing.
  - **`RunTreeLockHost` lives in a core module the CLI also uses**, not in
    `WorkflowInstanceRegistry`.
  - **Q6 reversed: a direct child continue while the root executes is refused in phase 4**
    ("the parent is running"). Running it concurrently bypasses the parallel-group checkout
    protections. Q7 (root continue refused while a direct-continued child runs) lands with
    `RunTreeLockHost`, as does Stop for a direct-continued child.
  - **CLI:** `append` always continues; `step edit/remove/reorder --child` are in scope
    (spec "The model" item 1). Q12 is moot: `run --run` is refused already.
  - **`CTRLYOKE_WORKING_FILE` inside an inline child names its `run.json`** (a released
    env var whose documented meaning is the run's workflow copy): the hooks and MCP docs
    say so when it lands.
  - **The spike must keep `npm test` green between steps**: keep writing a derived legacy
    `workflow.ctrlyoke.json` from the join through the spike, and do the ~40-reader fan-out
    and the flip to `run.json` only after the gate. The Q11 inheritance switch is its own
    step, not part of a behaviour-neutral one. Host-level undo is in the spike; the
    dashboard undo arm waits for the dashboard host step.
  - **Not applied:** the note's "a nested file child stores its snapshot in its own launch
    record". The launch record is immutable, so a follow-up could not edit it; left to the
    phase 5 design.
  - Accepted as recommended: Q1 (launch record in the manifest's
    `launchContext.definitionInputs`), Q2, Q3, Q4, Q8 (with the snapshot dedup), Q9, Q10.
    **Confirmed by Nathan (2026-12-03):** Q5 (a `finalStep` child's own appends persist into
    every later pass; that is how `finalStep` is meant to work), Q11 (a child launch inherits
    the parent's authored root), the Q6 reversal, and `CTRLYOKE_WORKING_FILE` naming an
    inline child's `run.json` (a deliberate change to a released env var's meaning in
    children; document it in the hooks and MCP docs when it lands).
- **Round 14 note findings, accepted (orchestrator, 2026-12-03; Nathan may overrule).** An
  inline child below a file child keeps the self-contained phase 2 layout until phase 5, like
  the file child itself. `history search --this-workflow` refusing child paths is fixed by 17a
  (reader fan-out) rather than filed separately. The bundle entry for a child's `run.json` gets
  its own name (the note's `child-state.json`), since `run.json` already names a bundle's
  descriptor. 15c lands before 15d, as the note orders them.
- **Round 15 deviations, accepted (orchestrator, 2026-12-03; Nathan may overrule).**
  - A joined child's definition revision is its root's revision, so a child mutation and a
    root mutation made from the same base conflict and one is refused (resynced, retryable),
    and a child commit advances the parent run's revision. The child timeline keeps its own
    `timelineRevision`.
  - The display `name` is never stored in a joined child's derived copy (a run file never stores
    it) and is excluded from the shadow comparison.
  - The child's write lock stays on the derived copy until the flip (17b); `run.json` is written
    inside it.
  - §4.2's "ctrlyoke's own guards never produce an orphan" is wrong: switching a stopped,
    started wrapper from inline to a file orphans its attempt. The orphan path is therefore
    real user data, which is why the `initialDefinition` fallback must land before 17b.
  - MCP `remove_step`/`reorder_steps` from a child's own execution move from 17c into round 16
    (fix1), because since 15d they silently lose the change. 17c keeps the CLI
    `step … --child` surface and the descendant `run` argument.
- **Round 16 deviations, accepted (orchestrator, 2026-12-03; Nathan may overrule).**
  - Partial child commits recover forward only: the root write is the commit point and a
    lagging child is regenerated from it. An interrupted transform's runtime side effects (a
    promoted group's admission, a `currentIndex` shift) are not replayed.
  - A child commit that fails after the root write is reported as an error that says the
    change landed. An MCP agent that retries may append twice; accepted until it causes
    trouble (it matches a top-level append whose response is lost).
  - The tree lock host reaches instances through `executionOptions.runTreeLockHosts`, not
    `SubWorkflowLauncher`'s host. Q6 is refused by the engine and `RunContinuationService`,
    not `RunLifecycleService` (which takes top-level addresses only).
  - A pause inside a direct-continued child releases the tree lock when its cycle ends, as a
    paused top-level run holds none; it is picked up again by another direct continue.
  - A lock kept after the root finished (a named worktree holding its terminal) refuses a
    direct continue with the "parent run is running" message. Safe; the wording is loose.
  - Only one direct continue per tree at a time: the validators refuse a second while the lock
    lists another child, so §6.4's "a second child joins the same lease" is unreachable from
    validated callers. Accepted for phase 4.
  - Joined-child undo is allowed while the child is `PAUSED` (top-level undo refuses it):
    it matches appends on a paused run, and the commit nudge updates the live instance.
  - 16c's undo arm sits in `WorkflowOrchestrator.syncStepsForUndoRedo` and resolves the child
    from the INLINE address, bypassing `InlineProjectionService`; 18a moves it behind
    `commitChildDefinition` when run-mode frames get sessions.
- **Round 17 deviations and decisions (orchestrator, 2026-12-03; Nathan may overrule).**
  - **§6.4 stands for the CLI.** 17c refused CLI `step edit|remove|reorder --child` whenever
    another process holds the tree, following the round 17 prompt rather than §6.4. The prompt
    was wrong: a definition write always goes through the transaction (the probe proves a live
    root adopts it), and MCP already allows it. Round 18 lifts the CLI refusal for definition
    writes; running a follow-up (`continue`/`append --child`) stays refused.
  - **Orphans read the newest id-bearing snapshot.** §4.2's "join `initialDefinition` with
    `run.json`" loses every post-launch follow-up once the copy is gone. The child timeline's
    definition snapshots (§5.5) keep `_runtime.stepId` like `initialDefinition`, and an orphan
    joins the newest one. This also restores bundle fidelity: an imported joined child stays
    orphaned and read-only (a settled root's inline ids regenerate on import; accepted), but
    keeps its steps.
  - `initialDefinition` and child snapshots carrying `_runtime.stepId` are an additive change
    inside timeline schema 3; no bump.
  - `readRunFileForDisplay` may show a child whose manifest is unreadable (display only);
    execution and mutation still fail closed.
- **Round 18 deviations, accepted (orchestrator, 2026-12-03; Nathan may overrule).**
  - A joined child's launch-context anchor is kept over an empty definition (§3.4/§5.3 assumed
    the full child definition); only `launchContextHash` is read from it.
  - Snapshots written before `eb78cfcdb` have no step ids, so an orphan built from one shows
    its steps without runtime. Development data only.
  - `ChildRunStore.readJoined` throws when a joined child's `run.json` is missing, and
    `runExists` reports a joined child with an unreadable manifest as present (reading it then
    names the manifest error).
  - Reclaiming a dead holder's lock while resuming that same run settles the run's children but
    leaves the run itself to the resumer (`97de1e825`).
- **Round 19 decisions and deviations (orchestrator, 2026-12-04; Nathan may overrule).**
  - **A shared wrapper step is executed if any child built from it ran it.** Every attempt of a
    segment and every `final-<pass>` child of a `finalStep` is rebuilt from the same wrapper
    body, so the transaction's executed-step and started-position guards take the union over
    all attempts and passes of that wrapper, not only the addressed child. Appends stay
    allowed (Q5: a `finalStep` child's appends reach later passes). An older attempt's frame
    stays editable under the same guards rather than being made read-only outright.
  - **The "parent has continued" note** shows only when the parent has moved past the
    wrapper step (the step completed successfully, or the parent records a later attempt),
    not when the child failed and the parent stopped on that step, since continuing the
    parent re-enters the child (§7.1).
  - **Continue is offered on a completed child that has pending steps** (queued follow-ups),
    as well as on a stopped or failed one.
  - Accepted from 18a/18b: there is no `APPEND_STEP` message; Queue and Run use
    `EXECUTE_PROMPT` with the queue/run actions, and Continue is the additive
    `CONTINUE_CHILD_RUN`. An undo from a run-mode frame ignores the name and properties the
    webview sends (Q3) rather than refusing. A child undo is refused while the child is in
    flight; definition edits are allowed (§6.4). The Run button in a child frame is a plain
    button.
  - `parentContinued` is computed from the wrapper's `_runtime` and recorded attempt, not by
    reading `SUB_WORKFLOW_SETTLED` events (§8.3's wording); equivalent once the rule above is
    applied, and it costs no timeline read.
  - "+N follow-ups" on a shared wrapper also counts a follow-up added through a sibling
    attempt on every attempt's row (it follows §8.5's formula). Accepted.
- **Round 20 decisions and deviations (orchestrator, 2026-12-04; Nathan may overrule).**
  - **Sibling union stops at one wrapper.** It covers attempts of one segment and passes of one
    `finalStep`, not cousins (a nested wrapper inside two attempts of an ancestor). Those
    cousins rebuild from the same nested body too; accepted for phase 4 and recorded for the
    phase 6 audit, since reaching one needs a rewind or relaunch of the ancestor.
  - **A sibling `run.json` that can't be read refuses the edit** (fail closed), as the guard
    is a safety check; a missing one means "ran nothing" (staging, file children).
  - **`parentContinued` treats a skipped wrapper as continued**, since a parent continue will
    not re-enter it (21-fix2). The round 19 rule said "completed successfully".
  - **Runs from before `_runtime.settingsDefaultedKeys`** (tagged releases up to v0.10.0)
    have no record of backfilled keys, so a child added to such a run still inherits the
    backfilled values. Accepted; documented in 21-fix3.
  - The phase 5 design note is written on Opus (a design task, rare by the model policy); Claude
    Code's weekly window was at 79%, so it runs on Copilot's `claude-opus-5.5`.
- **Phase 4 complete (round 21 review).** The requirement audit found no missing phase 4
  deliverable; the phase 2–4 design notes are in `dev/implemented/`.
- **Phase 5 design note review (round 21 review, orchestrator; Nathan may overrule).** The note
  stands (PD1–PD18 accepted), with these corrections, which 22-note applies to the note:
  - **Not every runtime flush takes definitions from disk.** A `skipMerge` write
    (`WorkflowInstance`'s token-totals handler → `updateWorkingFile(true)` →
    `WorkingFileManager.writeQueueState`) writes the queue's in-memory steps over disk. A
    phase 4 transaction commit to a running root (an inline follow-up) can be lost before the
    commit nudge, and always in the CLI (no registry). Fixed first (22-fix1); the recorder
    relies on it.
  - **Nested snapshots must survive the chain rebuild.** `rebuildChildChain` finds each level's
    wrapper in the level above's built definition, whose wrappers come from
    `buildSubWorkflowStepFromSource` (`WorkflowRootNormalization.ts`), which copies a fixed key
    list; `resolvedWorkflow` must be carried (23b1).
  - **The walker's snapshot descent is opt-in per caller.** `WorkflowStepPathRebaser` and
    `WorkflowBundleAnalyzer` must not rebase or collect a snapshot's paths against the parent's
    directory.
  - **The authored refusal must cover a top-level file step**: `inlineForbiddenKeyIssues`
    returns early for a string `workflow`, so the wrapper's own `resolvedWorkflow` is checked
    before that return.
  - **A file seed sets its own paths** in `loadJoinedChildLaunch` (`sourcePath` for the loader,
    `currentPromptFile.filePath`, `this.filePath`); the commit event's address type widens (or
    the recorder gets its own event) for a root parent.
  - Inventory additions for 24c: `ChildRunStore.settledState`, the own-file fallback in direct
    continuation (`WorkflowInstance.ts` ~3507), `runWriteLockPath`/
    `joinedChildStatePathForWrite`'s own-file fallbacks, the `OutputHistoryManager` token-totals
    repair; for 24a `InlineProjectionResolution.stepKindToken`; `ParallelGroupPreflight` loses
    `source.parsed` in 23d.
  - §12 re-split: 23b → 23b1/23b2, 23d → 23d1 (switch plus integration flips, which must land
    together) / 23d2; `materializeInlineChain` file levels move to 24a.
  - The note's §11 questions are renamed so they don't collide with phase 4's Q-numbers.
- **Phase 5 open questions, decided (orchestrator, 2026-12-04; Nathan may overrule):**
  - Q1: no reload from file within a run in phase 5; file children are added to
    `SYNC_WITH_FILE_PLAN.md`'s scope instead, and the source-changed notice points at Re-run.
  - Q2: file follow-ups are run-local (Re-run re-reads the file); no **Save as workflow file…**
    in phase 5.
  - Q3: self-contained children written by phases 2–4 stay as legacy read-only display until
    phase 6.
  - Q4: Edit in a new run on a file child keeps phase 3's behaviour (no pre-read at seeding).
  - Q5: no size cap; 23d2 logs a warning for a snapshot above 256 KB and records the measured
    flush cost.
- **Orchestration (round 22):** Copilot's AI credits are at 94%, so no step runs on
  copilot-cli; Claude Code's weekly window is at 79%, so claude-cli takes only the broad
  cross-module steps (22-fix1, 23a) and codex the bounded ones.
- **Phase 5 note corrections (round 22 review, orchestrator; Nathan may overrule).** Applied to
  the note's §2.6 in this review: the `finalStep` edit (`buildMergedFinalStepEdit`) is a carry
  caller; the definition-mode commit's own level arrives without ids, so it re-keys against the
  existing body before carrying (23-fix1); a snapshot on a step that is no longer a workflow step
  is dropped; `resolvedWorkflow` never joins `SUB_WORKFLOW_STEP_COPY_FIELDS` (it feeds
  `AUTHORED_STEP_FIELDS`). 23a's schema fallback (`definition: {type: object}`, the parser
  validates) is accepted.
- **Orchestration (round 23):** Claude Code's weekly window is at 81% (past the 80% warning,
  resets 2026-12-06) and Copilot's credits at 94%, so every round 23 step runs on codex-cli:
  `gpt-6.1-sol` for the cross-module plumbing (23b1, 23b2), `gpt-6.1-terra` for the bounded fixes
  and the new recorder module.
- **Round 23 decisions (orchestrator, 2026-12-04; Nathan may overrule).**
  - **The dashboard keeps refusing to open a file wrapper until 24a,** even once it has a
    snapshot. 23b1 widened `resolveInlineWrapper`/`resolveInlinePath` to return file wrappers
    with a snapshot; every dashboard caller that still casts `.workflow` to an inline body
    (`InlineProjectionService`, `InlineChainMaterializer`) checks the accessor's `kind` and
    keeps today's "file child not run" refusal for a file level, so 23d1 recording snapshots
    cannot make a frame project a path string. 24a replaces those refusals with file levels.
  - **The recorder takes only the root locks** (descriptor → root run file), as §3.3 says. It
    reads launch records, never `run.json`, so the extra child state lock only made a record
    wait on runtime writers and would deadlock a caller already holding it.
  - **No `gpt-6.1-terra` for multi-part fix steps.** Two of two round 23 fix steps on it
    committed part of their scope. `gpt-6.1-sol` did the large plumbing steps fully; it takes
    the codex steps now.
- **Orchestration (round 24):** Codex's 5-hour window was at 85% (resets about an hour after
  queueing) and Claude Code's weekly window at 81% (resets 2026-12-06); Copilot's credits are at
  94%. The two claude-cli `sonnet` steps are the ones codex has failed at (the refusal matrix,
  deferred twice) or that the note assigns to claude (23d1, the switch); the first queued step
  is a claude step so the codex window resets before the codex steps start.
- **Round 24 decisions (orchestrator, 2026-12-04; Nathan may overrule).**
  - **A snapshot keeps an authored `parallelGroups: []`.** 24-fix4 lets the snapshot boundary
    accept exactly `[]` (the type allows `parallelGroups?: []`), so a file's explicit empty
    topology rebuilds byte-identically; non-empty groups stay forbidden (their ids are minted
    at random, §1.3). Accepted and applied to the note's §2.6.
  - **`continue --child --headless` and similar execution-mode flags are per-invocation**, not
    settings edits: they apply in memory and are not refused on a joined child.
  - **`rerun --child` is not an option** (commander rejects it); re-run is by parent only. The
    refusal matrix pins it.
  - **CHANGELOG during phase 5:** steps do not add entries for internal fixes to the unreleased
    sub-workflow feature; user-visible behaviour changes update the existing sub-workflow
    entries in place (23d2 for the lifted file-child refusal), and 24d rewrites them.
- **Orchestration (round 25):** Claude Code's weekly window is at 83% (resets 2026-12-06), so
  only 24a (the note assigns it to claude; broad host work) runs there on `sonnet`; the rest
  run on codex `gpt-6.1-sol`, which completed every round 24 codex step in full.
- **Round 25 decisions (orchestrator, 2026-12-04; Nathan may overrule).**
  - **No script-path fallback beside a file child's source.** 23d2 found that scripts never
    resolve against the workflow file's folder (lookup is execution dir, workspace root,
    `.ctrlyoke/`, `~/.ctrlyoke/scripts/`), so the note's §3.6 "relative script resolves against
    `sourcePath`" was wrong for scripts; it holds for `@` references and nested `workflow:`
    paths. 23d2 added a fallback for file children only, which makes a file behave differently
    as a child than when run on its own, skips inline children inside it, and turns a
    same-named file beside an external-root child into a security refusal instead of a shell
    command. 26-fix1 removes it, and the test asserts a file child resolves a script exactly
    as the same file run top-level does. Scripts travelling with a child file can be a later,
    separate feature for top-level and child runs alike.
  - The trust identity of a file level whose execution worktree is gone is the **mapped**
    source path on every surface (frame and Test run), as a trust approval follows the file
    the user can see.
- **Orchestration (round 26):** Claude Code's weekly window is at 84% (resets 2026-12-06), over
  the 80% warning, so every round 26 step runs on codex `gpt-6.1-sol`, including 24c (the
  note suggests claude for broad deletions).
- **Round 26 decisions (orchestrator, 2026-12-04; Nathan may overrule).**
  - **The phase 5 note's §13 spec amendments are applied** (Status, Layout "Every child is
    joined", Execution "Inline inheritance vs file rules" and "Refused on any child", Test runs,
    Bundles, Phases item 6), since 24c landed.
  - **Duplicate same-file wrappers need a real identity in definition-mode commits.** Dropping
    both copies whenever their body is edited loses follow-ups for an edit that never touched
    them. 27-fix1 gives the commit an identity that survives authoring: the host maps each
    authored step to the stable id of the session step it came from (the frame session knows
    which step the client edited, inserted, removed or moved). If no such mapping exists
    without a protocol change, it carries same-file duplicates by occurrence order only when
    their relative order and authored fields are unchanged, and still drops on a reorder;
    never swaps.
  - **A source the check does not read is `UNCHECKED`, not `MISSING`.** `sourceState` is
    unreleased (phase 5), so the new value is additive; the webview shows no marker or banner
    for it. A frame gets an explicit host flag for "this level has a recorded copy" rather than
    inferring it from `sourcePath`.
  - **The scanner fails closed on a joined child**: an unreadable `run.json` with a running or
    paused manifest still counts as active (a missing `run.json` means legacy, never active).
  - Accepted from 24c: a legacy refusal names the action; an untrusted joined child keeps its
    plain error; `SubWorkflowLauncher` takes a root (non-child) resume's revision from the
    manifest.
- **Orchestration (round 27):** Codex's 5-hour window read 100%, and Nathan says new Codex steps
  stay blocked until about 2:45; Claude Code's weekly window is at 86% (resets 2026-12-06) and
  Copilot's credits at 94%. Every round 27 step therefore runs on claude `sonnet`.
- **Orchestration (round 28):** Claude Code's weekly window is at 88% (resets 2026-12-06), so
  only the small 28-fix2 runs there on `sonnet`; 28-fix1 and the phase 6 deletion run on codex
  `gpt-6.1-sol` now that its block has lifted.
- **Round 27 decisions (orchestrator, 2026-12-04; Nathan may overrule).**
  - **A corrupt child blocks deleting its parent only while the tree is actually running.** An
    unreadable `run.json` with a RUNNING/PAUSED manifest counts as active only while the root
    run's runner lock is live (same liveness rule the lock already uses: PID alive and heartbeat
    under 30 s). With no live lock the child is stale: trash and retention proceed and log a
    warning. Fail-closed stays for the window where a crash-free run is merely mid-write.
  - **Parallel group members need no separate source key** (27-fix2's finding): run files keep
    members in the flat `steps` list under their own `stepId`.
  - **A migration recursing into nested definitions stays a documented rule, not code**, until a
    migration actually changes a step field (`CONTRIBUTING.md` "Changing the schemas").
- **Orchestration (round 29):** Codex's 5-hour window reads 100% until about 02:10 UTC,
  Claude Code's weekly window is at 89% (resets 2026-12-06) and Copilot's credits at 94%. The
  subtle snapshot fix runs on claude `sonnet`; the mechanical cleanup runs on antigravity
  `claude-sonnet-5-5-high` (same model family, its quota unused), which is also a first trial
  of that harness for a headless step here.
- **Round 28 decisions (orchestrator, 2026-12-04; Nathan may overrule).**
  - **An unchanged nested body keeps the server's copy verbatim.** Below the edited level
    (and on every sibling of the edited path) no id is trusted, but a client cannot have
    changed a body it sends back unchanged. When a nested inline body, or a whole sibling
    step, deep-equals the previous one in everything authored (ids, fields and any supplied
    `resolvedWorkflow`, compared through the same canonical form the snapshot hash uses),
    carry keeps the previous object, recorded copies included. A body that differs in any way
    falls to the ambiguous-duplicate guard as today. This replaces round 27's "trust nested
    ids" without its id-reuse hole, and covers the joined-child path, whose definition is
    rebuilt from disk and so equals disk wherever the user didn't edit.
  - **A child whose manifest and `run.json` disagree is judged by the root lock.** If the
    manifest says RUNNING/PAUSED and `run.json` is unreadable _or_ readable but not itself
    running or paused, the child counts as active only while the root run's runner lock is
    live, same as the round 27 rule. When both agree, nothing changes.
  - **The "sticky `skipped`" source-check item was unreachable** (28-fix2's finding, confirmed
    in review); its restated rule and test stay.
- **Round 29 decisions (orchestrator, 2026-12-04; Nathan may overrule).**
  - **The unchanged-body comparison includes `_runtime`.** 29-fix1 compares whole steps, so a
    sibling whose run state moved between the client's read and the commit falls to the
    duplicate guard. Accepted: ignoring `_runtime` would mean returning the recorded object
    over the client's runtime, and a started step's content is not the client's to change
    anyway. The audit checks that a started wrapper's recorded copies survive an edit
    elsewhere at its level.
  - **Queued prompts cite large commits by bare hash, never as a commit reference.** A
    reference expands the whole diff ahead of the instruction (see the round 29 entry).
- **Orchestration (round 31):** Claude Code's weekly window is at 90% (resets 2026-12-06) and
  Codex's 5-hour window is spent until about 02:10 UTC. The antigravity headless step in round
  30 failed because its agent backgrounds long commands and cannot wait on them headless, so
  antigravity steps now run **interactive**. The banner and CLI/MCP test steps run on
  antigravity `claude-sonnet-5-5-high` (interactive); the core test step, which needs the
  most judgement about the snapshot code, runs on claude `sonnet`.
  `append_step` refused `endCondition: { use: "committed" }` with "preset 'committed' is used as
  undefined; attach it as undefined" (`workflow_status` lists the preset with no `usedAs`; the
  message is not in this branch's source, so it comes from the installed ctrlyoke running the
  workflow). Round 31's steps are queued without it, so the round 32 review checks by hand that
  each step committed and left a clean tree.
- **Orchestration (round 32):** Codex's 5-hour window and antigravity's third-party window are
  both spent, so the banner step runs on claude `sonnet`, headless, foreground waits. Never
  queue claude or GPT models on antigravity (Nathan): their quota there is tiny. A follow-up
  that continues a failed step must name it by number (`$step:N`), not `$previous`, which skips
  steps that produced no output.
