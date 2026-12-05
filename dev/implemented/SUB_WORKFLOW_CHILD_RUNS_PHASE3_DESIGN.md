# Sub-workflow child runs: phase 3 design (dashboard, CLI, MCP)

**Status:** design note for rounds 8–9 of
`dev/implemented/SUB_WORKFLOW_CHILD_RUNS_REDESIGN_PLAN.md` (the spec). It replaces the interim
child view of the phase 2 note (`SUB_WORKFLOW_CHILD_RUNS_PHASE2_DESIGN.md` §2.4) and builds on
the INLINE address of `INLINE_WORKFLOW_PROJECTION_DESIGN.md` §1. Symbols were checked against
`4b5297fb1`. **Decision** marks a choice the spec leaves open; **Contradiction** marks code
that disagrees with the spec.

## 0. Where phase 3 starts

Done in rounds 3–7, and not redesigned here:

- Children live at `run-<ts>/children/<segment>/<attempt>/`. `RunAddress`/`ChildRunAddress`,
  `WorkflowPaths.runAddress*`, `listChildAttempts`, `resolveChildRunSelector`,
  `childAddressOf`, `isSameRunAddress`, `parentAddressOf`.
- `src/utils/ChildRunSelector.ts` (Node-free): `formatChildRunSegment` (12-hex level-1
  segments, `final-<pass>`), `resolveChildSegmentStep` (+ `ChildRunSegmentCollisionError`),
  selector parse/format, `ChildRunLevelSelection` and `inlinePathToChildRunSelector` (no
  production caller). `src/utils/ChildRunIdentity.ts`: `childRunAddressOf`,
  `latestChildPass`, `runtimeChildKey`, `settlementChildKey`.
- **Interim child view:** the RUN arm of `WorkflowLineageViewAddress` has `child?:
ChildRunPath`; `RunViewPublisher` reads it (`runAddressOfView`, `bindClientToChildRun`,
  `childViewClients`, `CHILD_RUN_VIEW_WORKFLOW_ID_PREFIX`, `buildChildCrumbs`,
  `RunViewLoadedMessage.childCrumbs`); the router gates it
  (`isChildRunViewAllowedRequest`, `mayNameChildRunAddress`,
  `WorkflowOrchestrator.isViewingChildRun`/`isBoundToLiveChildRun`). The webview has
  `ChildRunBreadcrumb`, `useDisplayedChildRun`, `OpenChildRunButton` (with
  `uiStore.unavailableRunKeys`), `utils/childRunLink.ts`, and links in
  `InlineProjectionBanners`, `SubWorkflowStepFields` and `InlineWorkflowSummaryCard`.
- **Inline projection:** `InlineProjectionService`/`InlineProjectionRegistry` keep a
  per-client frame stack. A frame on a RUN base freezes once its level-1 wrapper
  `hasStarted` (`applyReadOnly`, `wrapperReadOnlyState`), and its banner links one level
  deep only (`resolveChildRunLink` stops at level 1).
- CLI: `history show/steps --child` (read-only), `history steps` lists child segments and
  attempts, search prints a `--child` form, `run --json` `subWorkflowRuns` is a tree,
  mutating commands refuse `--child`. MCP: `run.child` on `read_output`/`workflow_status`,
  path-prefix lane check, `childRun` (one level) on a running workflow step.
- `WorkflowSummary.descendantAttention`, folded by
  `WorkflowInstanceRegistry.foldDescendantAttention`, is not rendered anywhere.
- 7c deleted the dropdown child tree. 5e deleted **Started by** and the child-run Test slot.
  `parentLineage`/`childLineages` no longer appear anywhere in `src/`.

## 1. The address

### 1.1 Shape

The INLINE arm of `WorkflowViewAddress` (`CtrlYokeTypes.ts`) gets one optional field:

```ts
| {
    workflowKey: WorkflowKey;
    kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
    base: WorkflowLineageViewAddress;   // RUN arm loses `child` (§6)
    inlinePath: InlinePath;
    /** Only when `base` is a RUN: one entry per `inlinePath` segment. */
    levels?: readonly ChildRunLevelSelection[];
  }
```

- `ChildRunLevelSelection` (`ChildRunSelector.ts`) stays `{pass?, attempt?}`. `pass` is
  allowed only on a `STEP_KEY_FORMAT.FINAL_STEP` segment. An empty entry `{}` means "the
  default" (§1.3). An absent `levels` is the same as all-default.
- `sameViewAddress` (`src/utils/WorkflowViewAddress.ts`), `describeViewAddress`,
  `parseClientViewAddress` and the webview's `utils/viewAddress.ts`
  (`workflowViewAddressKey`) compare and print `levels`. A DRAFT base with `levels` is
  rejected by the parser.
- **Hosted route** (`navigation/route.ts`): `inline=<pathKey>` stays. A new `levels=`
  parameter holds one `/`-joined token per level: empty, `<pass>`, `#<attempt>` or
  `<pass>#<attempt>`. An unreadable `levels=` is dropped (all-default), like an unreadable
  `inline=`.

**Decision: no new address kind.** The spec says to extend INLINE. A frame's mode (§2) is
derived from the address plus disk, so the same address shows the editable definition before
the step runs and the child run afterwards. A bookmark keeps working across that change.

### 1.2 Inline path ↔ `ChildRunPath`

An inline path names steps the way each level's definition does: the carried `stepId` at
level 1, positional ids (`p3`, `p3.2`) below, `finalStep` at any level. A child path names
directories: 12-hex at level 1, the positional id below, `final-<pass>`. Two pure helpers go in
`ChildRunSelector.ts`, replacing `inlinePathToChildRunSelector`:

```ts
/** Inline segment + selection → directory segment. Pure. Throws on a missing pass. */
export function childSegmentOfInlineSegment(
  segment: InlinePathSegment,
  pass?: number
): string;
/** Directory segment → inline segment and pass, resolved against the level's steps. */
export function inlineSegmentOfChildSegment(
  segment: string,
  steps: readonly { _runtime?: { stepId?: string } }[]
): { segment: InlinePathSegment; pass?: number } | undefined;
```

- Forward is `formatChildRunSegment(segment, pass)` at every depth. It already passes
  positional ids through and shortens UUIDs, so no definition is needed.
- Backward resolves a 12-hex segment with `resolveChildSegmentStep` against the **parent
  level's** steps and returns that step's full `stepId`. A positional segment maps to itself
  only if a step with that `stepId` exists at that level. `final-<n>` maps to
  `{segment: finalStep, pass: n}`. A collision returns `undefined` and the caller shows the
  notice of §1.4. The deleted `childRunSelectorToInlinePath` put the 12-hex string straight
  into the inline path. That is the bug this avoids.
- Only the host converts a child path into an INLINE address
  (`InlineChildRunResolver.inlineAddressOf`, §1.3), because level 1 needs the root run's
  definition. The webview never converts: anything that holds only a child path (search
  hits, summary rows, the runs list) sends `OPEN_INLINE_ADDRESS { child }` (§2.5).

### 1.3 Resolution and defaults

New host module `src/core/orchestration/InlineChildRunResolver.ts`:

```ts
interface ResolvedLevel {
  segment: InlinePathSegment;
  childSegment?: string;        // undefined: no child segment yet (finalStep with no pass)
  pass?: number;
  attempts: number[];           // listChildAttempts at this level, ascending
  passes?: number[];            // finalStep: passes recorded in childRunsByPass
  recordedAttempt?: number;     // the step's `_runtime.childRun`/`childRunsByPass[pass]`
  selected?: number;            // the attempt shown; undefined: this level has no run
}
interface InlineChildRunResolution {
  levels: ResolvedLevel[];
  runAddress?: ChildRunAddress; // set only when every level has a `selected` attempt
  notice?: InlineChildRunNotice;
}
resolve(stateRoot, address): Promise<InlineChildRunResolution>
inlineAddressOf(stateRoot, child: ChildRunAddress): Promise<InlineViewAddress | undefined>
```

It walks the levels. Level 1 reads the root run file. Level _k_ reads the run file of the
attempt selected at level _k − 1_, whose steps carry positional `stepId`s.

- **Default attempt (Decision):** the attempt the step's runtime records, if its directory
  exists. With no record, the level has **no run**. The spec says "latest attempt"; the
  recorded attempt is the latest launch except when the record was cleared by a "continue
  from step N" rewind. In that case the step is pending again in this run, and showing an
  old attempt as its current run would mislead. Older attempts stay reachable through an
  explicit `attempt` (breadcrumb picker, runs list).
- **Default pass (Decision):** the latest recorded pass (`latestChildPass`). The CLI still
  requires `final-<pass>` (spec Resolved questions). The view shows a pass picker whenever
  more than one pass exists.
- **Explicit attempt that does not exist** (deleted, or a bad link): fall back to the
  default with notice `ATTEMPT_MISSING` ("Attempt 2 of this step no longer exists; showing
  attempt 3"). With no default either, the level has no run and the notice is
  `RUN_DELETED`. **Explicit pass with no record:** the level has no run (it may not have
  started yet); no notice.
- The notice constants go in `DashboardConstants.ts` as `INLINE_CHILD_RUN_NOTICES`. The
  resolution never throws for missing data: unreadable run files and segment collisions
  degrade to "no run" with a notice, like `buildChildCrumbs` does today.

## 2. The merged view

### 2.1 Frame modes

Every INLINE frame gets a **mode**, computed on open and on every re-resolution:

| Mode           | When                                                                    | Shows                                                                                                                              | Editable                                                       |
| -------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **definition** | DRAFT base; or RUN base and some level up to this one has no run (§1.3) | The projected definition (today's projection), empty output pane                                                                   | As today: yes until the level-1 wrapper starts, then read-only |
| **run**        | RUN base and every level up to this one has a selected attempt          | The child run at `runAddress`: its own working file (steps with runtime) and its timeline, exactly what a top-level run view shows | No (phase 4)                                                   |

- "Step has not run in this run" is definition mode. If the level-1 wrapper has not started,
  the frame is editable and its Run slot is Test run, as today. If the wrapper started but
  this deeper step has not launched yet, the frame is read-only definition mode with the
  existing `STEP_STARTED` banner. Its definition still projects from the root's authored
  wrapper, which equals the child's copy until phase 4.
- **A run-mode frame reads the child's own run file.** Phase 2 children are self-contained,
  so this is what actually ran, settings defaults included. Phase 4 swaps the source for the
  join-on-read helper, and nothing in this view changes.
- **File children (Decision).** An inline path segment may name a `workflow: <path>` step
  only on a RUN base, and only when it resolves to run mode. There is no projection of a
  file to fall back on until phase 5's `resolvedWorkflow`. Open is refused otherwise ("This
  step has not run; open its file to edit it"). `resolveInlineWrapper` keeps refusing file
  steps for definition mode.
- `InlineProjectionFrame` (`InlineProjectionRegistry.ts`) gains `mode`, `levels`
  (`ResolvedLevel[]` for its path) and `runAddress?`. `InlineProjectionViewFrame`
  (`WebviewMessageTypes.ts`) gains `mode`, `selection?: {pass?, attempt?}` (the effective
  one), `attempts?: number[]` and `passes?: number[]`, all additive.

### 2.2 Publishing a run-mode frame

`InlineProjectionService.publishView` sends `INLINE_PROJECTION_VIEW` (frames, breadcrumb,
read-only state) as today. For a run-mode top frame it then asks `RunViewPublisher` for a
`RUN_VIEW_LOADED` whose `address` is the INLINE address, built by `readAddressedRunView` with
the frame's `runAddress`:

- `runAddressOfView` becomes `runAddressOfViewAddress(address, resolution)`. A RUN address
  maps to its root; a run-mode INLINE address maps to `resolution.runAddress`. The run list
  (`runSummaries`) stays the root lineage's.
- The webview's `RUN_VIEW_LOADED` handler (`inboundMessageRouter.ts`) accepts an INLINE
  address whose top frame is in run mode. It loads steps and history exactly as for a run.
  `useIsViewingInlineProjection` stays true, so every edit control keeps its projection gate.
- `LOAD_RUN_VIEW_PAGES` and `FIND_IN_RUN_VIEW` accept a run-mode INLINE address and resolve
  it through the same function. `mayNameChildRunAddress` and `messageNamesChildRunAddress`
  are deleted with the RUN `child` arm (§6).
- **Binding.** A definition-mode frame keeps the client bound to the parent's instance
  (projection design §2). A run-mode frame binds as `bindClientToChildRun` does today: to
  the live child instance (`findInstanceForRunAddress(runAddress)`) when this process runs
  it, otherwise to a placeholder id that matches no live message. Moving from run mode back
  to definition mode or to the base re-announces the parent binding (today's
  `leavingChildView`). That logic moves out of `bindClientToAddressedLineage` into one
  `bindClientToShownRun(clientId, runAddress | lineage)` in `RunViewPublisher`.

### 2.3 Re-resolution and live updates

A client's stack is re-resolved (`reresolveClient`) on the triggers it already has (base run
revision, queue state of the parent instance, draft broadcast), plus:

- **child launch, settle and delete**: `SubWorkflowStepRunner` records `childRun` in the
  parent's runtime, which already bumps the parent run view. Child deletion (§4.3) calls
  `invalidateRunViews` for the root. A frame can therefore move from definition mode to run
  mode on its own when the step launches. Its address does not change; only its mode does.
- **in-process child progress**: the child instance is bound, so its live output reaches the
  client like any bound run.
- **another process runs the tree (Decision).** There is no child `runner.json` to watch.
  `ExternalRunWatchCoordinator` gains a per-client watch on the shown child's
  `manifest.json` and `events.jsonl` (debounced 250 ms, dropped when the client leaves the
  frame), and re-publishes the run view. This is the "snapshot only" risk in phase 2 note
  §9, now closed.

### 2.4 Controls in phase 3

Run mode is read-only until phase 4. Rules:

| Control                                                                                                    | Run mode                                                                                                              |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Follow-up composer (prompt input with Run/Queue)                                                           | **Shown disabled**, with the tooltip "Follow-ups in a sub-workflow arrive in a later version. Use Edit in a new run." |
| **Edit in a new run**                                                                                      | Shown, enabled (§2.6)                                                                                                 |
| Test run (Run slot)                                                                                        | Shown, enabled (§2.7)                                                                                                 |
| Stop, steer, interrupt, headless approval                                                                  | Shown only while bound to the live child. Stop stops that child only (stop request `target`, phase 2 §4)              |
| Re-run, Resume/Continue, New Run (Don't Start), Schedule, Save/Save As/Export, step add/insert/drag/delete | **Hidden**                                                                                                            |
| Step editor                                                                                                | Opens read-only (`SELECT_PROMPT_FOR_EDIT` allowed). Properties panel read-only                                        |
| Show output, export output, worktree diff, snapshot content, content preview                               | Shown. They act on the shown child run (§2.5)                                                                         |

Only the composer is disabled rather than hidden, because it is the one place phase 4 adds
behaviour. Showing it now tells the user where follow-ups will go.

### 2.5 Router gate and messages

- **One gate.** While a client has frames, `DashboardMessageRouter` asks
  `InlineProjectionService.topFrameMode(clientId)`. Definition mode uses the existing
  `isInlineProjectionAllowedRequest`. Run mode uses today's child allowlist, renamed
  `isInlineRunViewAllowedRequest` (`CHILD_RUN_VIEW_READ_ONLY_TYPES`,
  `CHILD_RUN_VIEW_RECORD_READ_TYPES`, and `CHILD_RUN_VIEW_LIVE_CONTROL_TYPES` while
  `isBoundToLiveChildRun`). `isViewingChildRun` and `isBoundToLiveChildRun` read the top
  frame's `runAddress` instead of a RUN `child`.
- **Record reads act on the shown run.** `SHOW_OUTPUT`, `EXPORT_OUTPUT` and
  `VIEW_WORKTREE_DIFF` act on the bound instance today, so an unbound child view acts on the
  root (Progress, round 4 carry-over). Their handlers resolve the client's shown run address
  first and read through `runAddress*` paths. The bound instance is used only if it is that
  run's live instance.
- **New messages (all additive):**
  - `OPEN_INLINE_ADDRESS { address?: InlineViewAddress; child?: ChildRunAddress }`, exactly
    one of the two. It closes the client's stack and runs `restoreChain` for the address,
    with `levels`. Policy `SWITCHES`. Every navigation into a child goes through it: summary
    row **Open →**, a runs-list entry, the breadcrumb pass/attempt picker, search hits with
    `childPath`, and **Edit in a new run**.
  - `EDIT_INLINE_IN_NEW_RUN { address: InlineViewAddress }` (§2.6).
  - `LIST_STEP_CHILD_RUNS` / `STEP_CHILD_RUNS`, `DELETE_CHILD_RUN` (§4.3).
  - `LOAD_CHILD_RUN_CHANGES` / `CHILD_RUN_CHANGES` (§4.2).
  - `CHILD_RUN_ROWS_UPDATED` (§4.1).
- **Multi-client.** Stacks stay per `clientId`. Run-view fan-out keys on
  `workflowViewAddressKey`, which now includes `levels`. Two tabs on different attempts of
  one step are two addresses. A child delete re-resolves every client whose resolution
  named that attempt.

### 2.6 Edit in a new run

Shown in the header of a run-mode frame and in the read-only banner of a definition-mode
frame on a started wrapper. `EDIT_INLINE_IN_NEW_RUN` does three things:

1. Refuses while the root lineage executes, with the error `prepareNewRun` already gives
   ("Cannot prepare a new run while this workflow is executing").
2. Picks the target run (**Decision**): the lineage's newest unstarted run
   (`RunSummary.unstarted`) **if** the inline path resolves there to a wrapper whose
   authored definition (`toAuthoredInlineDefinition`) equals the one on screen. Otherwise
   it seeds a new run from the base run (`RunLifecycleService.prepareNewRun` with the base
   address; `seedNewRun` keeps level-1 `stepId`s, and deeper positional ids are unchanged).
   The equality check stops it from silently opening a different definition than the one
   the user was looking at.
3. Opens `{base: RUN target, inlinePath}` with no `levels` via `OPEN_INLINE_ADDRESS`. The
   new run is unstarted, so the frame is definition mode and editable.

For a file child, the path segment is a file step, which has no definition mode (§2.1). The
action opens the new run's base view with that step selected instead.

### 2.7 Test run

**Contradiction:** the spec says the Run slot on any inline path, started or not, is Test run.
`InlineTestRunLauncher` refuses a started wrapper (`INLINE_TEST_RUN_REFUSAL_REASONS.READ_ONLY`,
and `planPlacement` returns `undefined`). Phase 3 removes both refusals: a Test run tests the
parent's committed definition in its own test lineage and never touches the parent run, so
starting the wrapper changes nothing it relies on. `readReferenceParent` still applies only to
a level-1 frame on a RUN base. On a file child (run mode), Test run waits for phase 5; until
then the slot is hidden there.

## 3. One breadcrumb

- **Host-built.** `INLINE_PROJECTION_VIEW.frames` is the breadcrumb, as now. Each frame's
  `label` comes from `wrapperLabel` plus `formatFinalPassLabel(pass)` for a finalStep
  level. Its `selection`, `attempts` and `passes` come from the resolution (§2.1). The root
  crumb's title is `<workflow name> — Run <runId>` for a RUN base (today
  `ChildRunBreadcrumb` builds this client-side from `runSummaries`). The message gains
  `baseLabel?: string`, additive.
- **Client.** `InlineProjectionBreadcrumb` is the only breadcrumb for drafts, runs and
  children. A crumb renders `label`. It adds ` #<attempt>` when `attempts.length > 1` and
  shows a small chevron menu (attempts, or passes for finalStep) when there is more than one
  choice. Picking an entry sends `OPEN_INLINE_ADDRESS` with that level's selection changed
  and the deeper levels cut off: another attempt has different nested runs.
- **Back** stays `CLOSE_INLINE_PROJECTION { toDepth: depth - 1 }`. Crumb jumps stay
  `toDepth`.
- `InlineBreadcrumbBar` loses its child branch. `TestRunBreadcrumb` stays: an opened Test run
  is a separate lineage, not a child (see Amendments).

## 4. The parent's output pane

### 4.1 Child summary rows

**Data (host).** A new `src/core/orchestration/ChildRunRowReader.ts` builds one
`ChildRunRowData` per attempt of each workflow step in the run on screen (a root run, or a
run-mode child for its own children):

```ts
interface ChildRunRowData {
  child: ChildRunPathEntry; // relative to the run on screen
  stepId: string; // the launching step (positional below level 1)
  pass?: number;
  name: string; // child definition `name`, else `wrapperLabel`
  executionState: ExecutionState; // child run file `_runtime.executionState`
  stepsRun: number;
  stepCount: number;
  currentStep?: { label: string; status: StepStatus }; // live only
  startedAt?: number;
  completedAt?: number;
  activeExecutionMs?: number;
  tokenTotals?: WorkflowTokenTotals; // this attempt's tree (readRunTreeChildManifests)
  summaryLine?: string; // from the settlement
  failureMessage?: string;
  worktree?: SubWorkflowOutput["worktree"];
  changeCount?: { total: number; undone: number };
  descendantCount: number; // child dirs anywhere below this attempt
}
```

- **Sources:** the attempt's `manifest.json` (state, times, tokens), its run file (counts,
  current step), its `children/` (descendant count, tree tokens), and the parent's
  `SUB_WORKFLOW_SETTLED` event for that `segment#attempt` (worktree, failure, summary line).
  Results are cached per attempt by a stamp (manifest `lastUpdatedAt` and the run file's
  mtime), like `readHistoryCacheStamp`.
- **Summary line (Decision):** `SubWorkflowOutput` gains an optional `summaryLine` (the last
  non-empty line of the child's final response, or its failure message, cut to 200
  characters). `SubWorkflowStepRunner.recordSubWorkflowSettlement` writes it. It is an
  optional event field, read tolerantly like `ranWith`, so timeline schema 3 needs no
  bump. This saves tailing every child's `events.jsonl` on each parent view load.
- **Change count:** the distinct paths in the attempt's `WORKSPACE_SNAPSHOT_CAPTURED` events,
  minus those undone by `UNDO_APPLIED`/`REDO_APPLIED`. It comes from one streamed read of
  the child timeline, prefiltered on the event type string and cached by the stamp. It
  counts this attempt's own steps only (Decision; nested children get their own rows when
  drilled into).
- **Delivery:** `RunViewLoadedMessage.childRunRows?: ChildRunRowData[]` (additive). Live: the
  child instance's queue-state handler (`WorkflowInstanceRegistry`, the `state.childRun`
  branch that calls `foldDescendantAttention`) also schedules a throttled (500 ms)
  `CHILD_RUN_ROWS_UPDATED { run: RunAddress; rows }` to clients whose shown run is the
  child's parent. Another process: the watch of §2.3 also covers the parent's view of
  active children.

**Rendering (webview).**

- New `OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD` and `ChildRunRowView`, modelled on
  `ParallelGroupHeaderRowView`. `buildOutputRows` (`utils/outputRows.ts`) places a row at
  the workflow step's target: after its anchor, one per attempt, in attempt order. A finalStep
  pass gets its row under that pass's `FINAL_STEP_LABEL`.
- The `SUB_WORKFLOW_SETTLED` status row (`outputProjection.ts`,
  `isSubWorkflowSettlement`) is replaced by the child's row. It is kept only for a
  settlement with no `child` (`hasNoChildRun`, failed before launch). That keeps the failure
  message in the pane, as the spec asks.
- Row content: name, status icon, pass/member label (`FinalStepLabels`), `stepsRun /
stepCount`; duration, tokens and cost for **this attempt** (Decision, see Amendments); the
  summary line or failure, collapsed to one line; worktree branch, merge outcome and conflict
  files (the strings `subWorkflowDisplay` already builds for the status row); **View N
  changes** (`PromptChangesButton`, §4.2); **Open →**; `N nested` when `descendantCount >
0`. While running: the current step's label and status in place of the summary line.
- **"+N follow-ups" (Decision): defined in phase 4.** Its count depends on phase 4's
  runtime-only `run.json` (steps appended after the settlement). Adding the field then is
  additive. Phase 3 reserves no slot.

### 4.2 Changes and undo for a child attempt

`UndoRedoCoordinator` today is top-level only. Its messages carry `{workflowKey, runRef}`,
and it resolves the history path, run file and worktree from them
(`resolveHistoryFilePath`, `resolveUndoExecutionWorkspace`). Changes:

- `UndoPromptChangesMessage`, `RedoPromptChangesMessage`, `UndoWorkflowChangesMessage`,
  `RedoWorkflowChangesMessage` and `UndoRecordUpdatedMessage` gain `child?: ChildRunPath`
  (additive). The coordinator turns the pair into a `RunAddress` once, and passes it to
  `OutputHistoryManager.getHistoryFilePath(RunAddress)`, `readRunManifest` and
  `WorkflowPaths.runAddressFilePath`.
- **In-flight refusal** uses the **root** address (`isRunInFlight({workflowKey, runRef})`).
  That is "the tree executes", which is what the spec asks for.
- **Worktree:** the child's own `_runtime.worktree` if recorded (a D4b child), otherwise the
  nearest ancestor's (walk `parentAddressOf`), otherwise the root's. Today a child that
  inherits the parent's worktree records none, so the current code would restore into the
  main checkout. `validateRecordedWorktree` then applies unchanged, including the refusal for
  a removed managed worktree.
- `findPreImportTargets` reads the root's import boundary (bundles import whole trees).
- **Webview:** **View N changes** sends `LOAD_CHILD_RUN_CHANGES { run: ChildRunAddress }`.
  The host replies with the attempt's redacted history (the `readCachedRunHistory` payload).
  The client stores it in `uiStore.childChangeHistories[addressKey]` and opens the
  workflow-level changes dialog (`aggregateWorkflowUndoFiles`,
  `buildPromptUndoDialogModel`) over it, with `child` on every undo/redo it sends. In a
  run-mode frame, the steps' own change buttons send `child` from the frame's `runAddress`
  the same way.

### 4.3 Runs of this step

Replaces **Open run →** (`OpenChildRunButton` on `WorkflowStepItem` and `FinalStepFooter`):

- A `Runs (N)` button opens a popover (`StepChildRunsMenu`) and sends
  `LIST_STEP_CHILD_RUNS { parent: RunAddress | WorkflowLineageViewAddress; stepKey;
pass? }`. The host replies `STEP_CHILD_RUNS { entries }`. Each entry is
  `{runRef, runId, child: ChildRunPath, pass?, attempt, executionState, startedAt?,
completedAt?, current: boolean}`.
- **This run:** every attempt (and pass) of the step under the shown run, from
  `listChildAttempts` plus each manifest.
- **Other runs (level 1 only, Decision):** the root lineage's other runs, newest first, with
  their attempts for the same 12-hex segment (one `readdir` per run, at most `runs.maxRuns`).
  Deeper levels list only the current chain. Their positional segments are positions, not
  identities across runs (phase 2 note §9), so a cross-run list would mix different steps.
- Selecting an entry sends `OPEN_INLINE_ADDRESS { child }`. On a draft base the button shows
  only "Other runs".
- **Delete** on an entry sends `DELETE_CHILD_RUN { run: ChildRunAddress }`, after a
  confirmation. The host refuses while the tree executes, removes the attempt dir and its
  anchor subtree (`removeRunDefinitionAnchors` scope), and invalidates the root's views. The
  step's definition and runtime record are untouched. A missing recorded attempt is
  something D6 and §1.3 already handle. **Decision:** the delete is permanent, not trashed
  (see Q5).

### 4.4 Attention badge

Render `WorkflowSummary.descendantAttention` as a badge on the root's dropdown row
(`WorkflowList` row, beside the state icon), with a tooltip naming the need ("A sub-workflow
is waiting for input", "… is paused", "… failed"). Fix the three problems from the round 4
review:

- **Refresh only on queue change.** `foldDescendantAttention` also runs on
  `HeadlessApprovalPolicyService` request changes and on awaiting-input signals (next bullet)
  for a child instance, not only on `promptQueue.onDidChangeState`.
- **Any running PTY counts as waiting.** `DescendantAttention.waitingOnTerminal` is renamed
  `awaitingInput` (unreleased; `WorkflowSummary` is an internal message type). It is true when
  the child has a pending headless approval, or when `HookEventMonitor` delivered the derived
  `awaitingInput` event for the child's workflow id and no busy event (`userPromptSubmit`,
  `preToolUse`) has arrived since. A PTY in `TERMINAL_SESSION_STATUS.RUNNING` alone no longer
  counts. See Q11: the awaiting-input hook is installed only when the notification setting
  enables it (`HookNotificationPlan`).
- **Failed dropped on retire.** The registry keeps `retiredChildAttention: Map<rootRunKey,
Map<childPathKey, ERROR>>`, filled when a child in `ERROR` retires. It is folded with the
  live children and cleared when the root run starts a new execution or reaches a terminal
  state. While the root itself is in `ERROR`, the badge is not shown: the row already shows
  the error.

## 5. CLI and MCP gaps

Checked against the spec's "CLI and MCP":

| Spec item                                                                   | State                                                                                                                                                                                               | Phase 3                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `history list` drops child nesting                                          | Done: children are not lineages; `historyListRowParent` nests only test lineages                                                                                                                    | None                                                                                                                                                                                                                                                                                                  |
| `run --json` `subWorkflowRuns` tree                                         | Done (5c)                                                                                                                                                                                           | None                                                                                                                                                                                                                                                                                                  |
| MCP `read_output`/`workflow_status` select by child path                    | Done (`run.child`, path-prefix lane check)                                                                                                                                                          | None                                                                                                                                                                                                                                                                                                  |
| `workflow_status` reports running descendants nested                        | Partial: a running workflow step reports `childRun` (`McpLiveChildRun`) one level deep                                                                                                              | `McpLiveChildRun.activeChildren?: McpLiveChildRun[]`: the child's own running workflow steps, recursively, read from each child run file's `_runtime.childRun` records. Additive                                                                                                                      |
| `GlobalWorkflowStatusService` nests children                                | Missing: one row per lineage, nothing about children                                                                                                                                                | `GlobalWorkflowStatusRow.children?: GlobalWorkflowChildStatusRow[]`, a tree of active (running or paused) descendants: `{child, stepName, executionState, pauseReason?, currentStep, totalSteps, children?}`. Additive for MCP `global_status`; `ctrlyoke status` prints them indented under the root |
| CLI spelling `--child` on `history steps`/`continue`/`append`/`read-output` | `history show/steps --child` done; `continue`/`append`/`run --run --child` refused until phase 4. **Contradiction:** there is no `read-output` CLI command; `history show --child --step` covers it | None in phase 3 (amend the spec)                                                                                                                                                                                                                                                                      |

- `GlobalWorkflowStatusService` builds `children` from the root lock's `executingChildren`
  when the lock covers the run (`lockCovers`), plus one `listChildRunDirs` walk for paused
  descendants, reading only run files whose state is active (the `findActiveDescendant`
  scan, generalised to `listActiveDescendants` in `ActiveDescendantScanner.ts`).
- `ctrlyoke status --json` carries the same field. CLI JSON envelopes change additively.

## 6. Deletions

The spec's delete list, minus what 5e and 7c removed:

- RUN arm `child` (`WorkflowLineageViewAddress`), `runAddressOfView`'s child branch,
  `bindClientToChildRun`/`childViewClients` (folded into `bindClientToShownRun`),
  `buildChildCrumbs`, `ChildRunCrumb`, `RunViewLoadedMessage.childCrumbs`,
  `uiStore.childRunCrumbs`, `RUN_UNAVAILABLE_NOTICES.SUB_WORKFLOW_RUN` (replaced by
  `INLINE_CHILD_RUN_NOTICES`), `assertRunAvailable`'s child branch.
- `messageNamesChildRunAddress`, `mayNameChildRunAddress`, `CHILD_RUN_ADDRESS_READ_TYPES`.
  `requireTopLevelRunView` (19 call sites) and its `ChildRunDirectAction.ts` helper: with no
  `child` on the RUN arm the type system guarantees it. `ChildRunDirectActionError` stays for
  CLI/MCP direct actions until phase 4.
- Webview: `ChildRunBreadcrumb`, `useDisplayedChildRun` (`useIsViewingChildRun` call sites in
  `Header`, `WorkflowControls`, `EditorFooter`, `StepEditor` switch to the frame mode),
  `OpenChildRunButton`, `uiStore.unavailableRunKeys` and its setter, `utils/childRunLink.ts`
  (`childRunLinkOf`/`childRunLinkAddress`; `useSubWorkflowStepCard.workflowRun` becomes the
  runs-menu input), the "Open the child run" links in `InlineProjectionBanners`,
  `SubWorkflowStepFields` and `InlineWorkflowSummaryCard`, and
  `InlineProjectionReadOnlyState.childRun` (the frame's own mode replaces the link). The
  `SUB_WORKFLOW_DASHBOARD_LABELS` entries `openRun`, `runDeleted` and `breadcrumbNav`, and the
  settlement status-row path for settlements with a `child`.
- Tests: `ChildRunAddressView.test.tsx` and the interim-view
  cases in `RunViewPublisher`/router tests are rewritten for the merged view.

## 7. Persisted-format and protocol impact

| Store / contract                                            | Change                                                                                                                                                                  | Bump?                             |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Timeline (3)                                                | `SUB_WORKFLOW_SETTLED.summaryLine` optional                                                                                                                             | no                                |
| Run file, lock, anchors, bundles                            | none                                                                                                                                                                    | no                                |
| Webview/hosted protocol                                     | INLINE `levels`; new messages (§2.5); additive fields on `INLINE_PROJECTION_VIEW`, `RUN_VIEW_LOADED`, undo messages; RUN `child` and `childCrumbs` removed (unreleased) | n/a (same build serves both ends) |
| Hosted route                                                | `levels=` added; old links without it resolve to defaults                                                                                                               | no                                |
| MCP `workflow_status`, `global_status`; CLI `status --json` | `activeChildren`, `children` added                                                                                                                                      | additive                          |

## 8. Step breakdown

Each step is one session and leaves `npm test` green. Docs land in the step that changes what
users see.

**Round 8: the merged view**

1. **Address and resolver** (cross-layer, behaviour-neutral).
   - INLINE `levels`; `sameViewAddress`, `describeViewAddress`, `parseClientViewAddress`,
     webview `viewAddress.ts`; route `levels=`.
   - `childSegmentOfInlineSegment` / `inlineSegmentOfChildSegment` (delete
     `inlinePathToChildRunSelector`); `InlineChildRunResolver` (`resolve`,
     `inlineAddressOf`); `INLINE_CHILD_RUN_NOTICES`.
   - Tests: Mocha resolver tests on synthetic trees (`src/test/helpers/childRunTree.ts`):
     recorded vs latest attempt, rewound step (no run), deleted attempt fallback, finalStep
     default pass, 12-hex collision, unreadable run file, level-2 positional resolution.
     `ChildRunSelector` unit tests for both helpers. Vitest route round trip.
2. **Run-mode frames on the host.**
   - Frame `mode`/`levels`/`runAddress`; `open`/`restoreChain` with `levels`;
     `OPEN_INLINE_ADDRESS`; file-step segments allowed in run mode only.
   - `RunViewPublisher`: `runAddressOfViewAddress`, `RUN_VIEW_LOADED` for a run-mode INLINE
     address, `bindClientToShownRun`; paging and find accept it.
   - Router: `topFrameMode` gate, `isInlineRunViewAllowedRequest`; record reads act on the
     shown run.
   - Re-resolution on launch, settle and delete. The RUN `child` view keeps working in
     parallel until step 4.
   - Tests: Mocha on `InlineProjectionService` and the router: open a started wrapper → run
     mode with the child's history; definition → run transition on launch; live child
     binding and leaving it; refusals in run mode; `SHOW_OUTPUT` on an unbound child reads
     the child.
3. **Webview merged view and breadcrumb** (UI-only).
   - `RUN_VIEW_LOADED` with an INLINE address; `InlineProjectionBreadcrumb` with root run
     label, ` #attempt` and the pass/attempt picker; controls per §2.4;
     `navigateToWorkflowAddress` sends `OPEN_INLINE_ADDRESS` for INLINE.
   - Existing links (**Open run →**, banners, summary card) switch to `OPEN_INLINE_ADDRESS`.
   - Tests: Vitest for both modes, the disabled composer, hidden controls, picker
     navigation, Back.
   - Docs: `docs/guide/dashboard.md` (opening a sub-workflow), `docs/workflows/sub-workflow-steps.md`
     ("Viewing a child run").
4. **Delete the interim view** (broad deletion; give it to claude-cli).
   - Everything in §6 except the settlement status row and `OpenChildRunButton` (round 9).
     Search hits with `childPath` open via `OPEN_INLINE_ADDRESS { child }`. The hosted
     route never had `child`.
   - Tests: rewrite or delete the interim-view tests; `npm run typecheck` proves no RUN
     `child` remains.
5. **Edit in a new run and Test run on started wrappers.**
   - `EDIT_INLINE_IN_NEW_RUN` with the reuse rule of §2.6; the header and banner buttons.
   - Remove `InlineTestRunLauncher`'s started-wrapper refusals; show Test run in run mode
     (inline only).
   - Tests: Mocha on reuse vs seed, refusal while executing, path reopened editable; Test
     run of a started wrapper leaves the parent run untouched. Vitest for the buttons.
   - Docs: `sub-workflow-steps.md` (editing after a run), dashboard Test run section;
     `CHANGELOG.md`.

**Round 9: rows, runs, attention, CLI/MCP**

1. **Summary-row data** (host).
   - `summaryLine` at settlement; `ChildRunRowReader` with stamp cache;
     `RUN_VIEW_LOADED.childRunRows`; throttled `CHILD_RUN_ROWS_UPDATED`; the external watch
     of §2.3.
   - Tests: Mocha on rows for running, completed, failed, multi-attempt and finalStep
     children; tree token totals; cache hit; throttle; a settlement without `child` gives no
     row.
2. **Summary-row UI.**
   - `SUB_WORKFLOW_CHILD` row kind, `ChildRunRowView`, placement in `buildOutputRows`,
     settlement status row kept only for `hasNoChildRun`, **Open →**, nested count, live
     current step.
   - Tests: Vitest in `outputRows` and the component.
   - Docs: `sub-workflow-steps.md` (output of a workflow step).
3. **Changes and undo for a child attempt.**
   - `child?` on undo/redo messages; `UndoRedoCoordinator` on `RunAddress` (history,
     manifest, worktree walk-up, root in-flight check); `LOAD_CHILD_RUN_CHANGES`; the
     row's **View N changes** and the run-mode step buttons.
   - Tests: Mocha: undo in a child restores into the inherited worktree; refused while the
     tree runs; conflict when a later parent step changed the file; removed managed worktree
     refused. Vitest: the dialog opens over the loaded child history.
4. **Runs of this step and child deletion.**
   - `LIST_STEP_CHILD_RUNS`/`STEP_CHILD_RUNS`, `DELETE_CHILD_RUN`; `StepChildRunsMenu`
     replacing `OpenChildRunButton`; delete the button and its labels.
   - Tests: Mocha listing (this run, other runs at level 1 only, finalStep passes) and
     delete (refused while executing, anchors removed, viewers re-resolved). Vitest for the
     menu.
   - Docs: `dashboard.md`, `sub-workflow-steps.md` ("Deleting a child run").
5. **Attention badge.**
   - Rename to `awaitingInput`; the new refresh sources; `retiredChildAttention`; badge in
     `WorkflowList`.
   - Tests: Mocha on `WorkflowInstanceRegistry` (approval pending → badge; running PTY alone
     → no badge; failed child kept after retire, cleared on the next execution). Vitest for
     the row badge.
   - Docs: `dashboard.md`.
6. **CLI and MCP.**
   - `McpLiveChildRun.activeChildren`; `GlobalWorkflowStatusRow.children` and
     `listActiveDescendants`; `ctrlyoke status` rendering.
   - Tests: Mocha in `McpServer.test.ts` and `GlobalWorkflowStatusService` tests on synthetic
     trees (grandchild running, paused child, no children unchanged byte for byte), CLI
     status output.
   - Docs: `docs/reference/mcp-tools.md`, `docs/cli/ctrlyoke.md`; `CHANGELOG.md`.

## 9. Risks and open questions

**Questions for Nathan** (each with the recommended answer)

- **Q1: default attempt.** Recommended: the step's recorded attempt; no record means no run
  (definition view). Alternative: highest attempt on disk, as the spec says. That shows an
  old run for a step that a rewind made pending again.
- **Q2: finalStep default in the view.** Recommended: the latest recorded pass, with a picker.
  The CLI keeps requiring a pass.
- **Q3: file children before phase 5.** Recommended: run mode only. Opening one that has not
  run is refused with a pointer to the file.
- **Q4: Edit in a new run reuse.** Recommended: reuse the newest unstarted run only when its
  wrapper's authored definition equals the one on screen; otherwise seed from the viewed run.
- **Q5: deleting a child attempt.** Recommended: permanent, with confirmation. Trashing a
  single attempt would need a new trash item kind and a restore that re-links into a parent
  run that may have moved on.
- **Q6: Test run on a started wrapper.** Recommended: allow it, as the spec says (the code
  refuses today).
- **Q7: row totals.** Recommended: per attempt, including that attempt's descendants. The
  spec says "summed over the child's attempts", which contradicts "a row per attempt".
- **Q8: change scope.** Recommended: an attempt's own steps. Grandchildren's changes appear
  on their own rows one level down.
- **Q9: "+N follow-ups".** Recommended: define it in phase 4.
- **Q10: composer in run mode.** Recommended: shown disabled with a tooltip, not hidden.
- **Q11: awaiting-input signal.** The derived `awaitingInput` hook is installed only when
  `notifications.events.awaitingInput` is on (`resolveHookNotificationPlan`). Recommended:
  phase 3 uses it when present plus pending headless approvals, and does not change hook
  installation. A follow-up could install the awaiting-input rule for every interactive step,
  independent of notifications.

**Risks**

- **A run view under an INLINE address.** Some webview code may branch on
  `kind === RUN` to decide a run is shown (history paging, run summary banner, output
  minimap). Step 3 must audit `WORKFLOW_VIEW_ADDRESS_KIND.RUN` sites in the webview. An INLINE
  address must fall to the restrictive path for edits but to the run path for display. A
  helper `isRunShown(address, frameMode)` keeps that in one place.
- **Positional segments (I10).** A run-mode frame reads the child's own run file, so it never
  mislabels. A definition-mode frame below a started wrapper still projects from the root's
  authored definition, where positions match until phase 4 lets the child's definition move.
- **Row read cost.** Each parent view load reads one manifest and one run file per attempt,
  plus a cached timeline scan. A loop step with hundreds of passes needs the stamp cache to
  hold. Cap rows at the latest 50 attempts per step, with a "Show all in Runs" link.
- **Change-count drift.** The host's count (distinct snapshot paths) can differ from the
  dialog's model (which drops paths without patch data) until the dialog loads. When the
  dialog loads it overwrites the row's count.
- **Undo worktree walk-up.** It assumes a child with no recorded worktree ran in its parent's
  execution root. Step 9.3 must test a child whose parent switched worktree between attempts.
- **Cross-process attention.** `descendantAttention` folds only in-process children. A tree run
  by the CLI shows no badge in VS Code; `ctrlyoke status` and `global_status` (§5) cover it.

## 10. Proposed spec amendments

- **Model 2 / Address:** "default: latest attempt" → "default: the attempt the step's runtime
  records; with none (never launched, or rewound) the step shows its definition, and earlier
  attempts are reachable from the breadcrumb and **Runs of this step**". For `finalStep`, the
  view defaults to the latest pass.
- **Address:** state that the INLINE address keeps its kind and gains `levels`, and that a
  frame is in definition or run mode depending on disk.
- **File children before phase 5:** a file step is reachable through the view only once it
  has run.
- **Dashboard, summary rows:** "duration, tokens and cost, summed over the child's attempts" →
  "for that attempt, including its descendants". "+N follow-ups" moves to phase 4.
- **Dashboard, Runs of this step:** "in the lineage's other runs" applies to level-1 steps
  only.
- **Dashboard, deleting a child run:** permanent, with confirmation; not trashed.
- **Dashboard, one breadcrumb:** an opened Test run keeps its own `TestRunBreadcrumb`.
- **Dashboard, attention badge:** "waiting on a terminal" means an awaiting-input signal or a
  pending approval, not a running PTY.
- **CLI:** drop `read-output` from the `--child` list (no such command; `history show --child
--step` covers it). Mark `history list` and the `subWorkflowRuns` tree as done.
- **CLI and MCP:** name the new fields: `workflow_status` `childRun.activeChildren`,
  `global_status`/`ctrlyoke status` `children`.
