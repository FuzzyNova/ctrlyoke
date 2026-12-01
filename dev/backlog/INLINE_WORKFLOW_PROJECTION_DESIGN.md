# Inline Workflow Projection Design (Phase 3)

Implementation design for Phase 3 ("Dashboard editing") of
[INLINE_WORKFLOW_DEFINITIONS_PLAN.md](../implemented/INLINE_WORKFLOW_DEFINITIONS_PLAN.md). It turns the plan's
"Editing an inline workflow in the dashboard", "The step editor after this change", the Test
run rules (I4, I11, the Test-run part of I9) and the Phase 3 acceptance checks into concrete
seams in the current code. Phases 0–2 have landed (normalizer, materializer, nested Dry Run,
`$parent:` resolution, step identity, child lineages). Where this document departs from the
plan, the change is listed in [Proposed plan amendments](#proposed-plan-amendments).

Symbols are cited as `path:symbol` and were checked against the tree at `a0de51238`.

## 1. The projection address

### Inline paths

An inline path names one inline definition, counted from the top-level definition the view's
base address holds:

```ts
// src/types/CtrlYokeTypes.ts
/** Segments from the base definition down to one inline definition (I10). */
export type InlinePath = readonly InlinePathSegment[];
/** Level 1: the carried `stepId` of a queue step, or STEP_KEY_FORMAT.FINAL_STEP.
 *  Level 2+: a positional key (`p2`, `p3.1`) or STEP_KEY_FORMAT.FINAL_STEP. */
export type InlinePathSegment = string;
```

- Level 1 uses the wrapper's carried `_runtime.stepId`, because working files keep top-level
  IDs (`src/core/WorkingFileManager.ts`, I10 (1)). Deeper levels have no stored IDs (nested
  `_runtime` is rejected), so they use `src/core/StepIdentity.ts:positionalStepIds`, the same
  keys a launched child gets. Reordering inside a definition remaps deeper segments; I10
  accepts this.
- `inlinePathKey(path)` / `parseInlinePathKey(key)` go in `src/core/StepIdentity.ts`. They join
  the segments with a new `STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR` (`"/"`) in
  `src/types/DashboardConstants.ts:STEP_KEY_FORMAT`. Neither a UUID nor a positional key can
  contain `/`. The key is used in URLs, test-lineage indexes (§5) and logs.
- A segment resolves through `resolveInlineWrapper(definition, segment)`, a pure function
  (§2). It returns the wrapper step (queue, parallel member or `finalStep`), or `undefined`
  when the segment no longer names an inline `type: workflow` step.

### The address kind

Add a third arm to `src/types/CtrlYokeTypes.ts:WorkflowViewAddress` and
`WORKFLOW_VIEW_ADDRESS_KIND.INLINE = "inline"` in `src/types/DashboardConstants.ts`:

```ts
| {
    workflowKey: WorkflowKey; // = base.workflowKey, so lineage-keyed UI keeps working
    kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
    base: WorkflowLineageViewAddress; // the DRAFT or RUN arm, never INLINE
    inlinePath: InlinePath;
  }
```

`WorkflowLineageViewAddress` is a new name for the existing two arms. A separate kind,
rather than an optional `inlinePath` on the DRAFT/RUN arms, makes every existing
`kind === DRAFT` / `kind === RUN` branch (about 170 sites in 40 files) fall through to its
"neither" path, which is the restrictive one. An optional field would let any branch that
ignores it treat a projection as its parent. In particular, the draft branches route
mutations to `getInstanceForClient(clientId)`, which stays the parent's instance (§2), so a
missed `inlinePath` would edit the parent. `src/utils/WorkflowViewAddress.ts` (`sameViewAddress`)
and `WorkflowOrchestrator.describeViewAddress` compare and print the new arm;
`src/ui/webview-react/utils/viewAddress.ts` gets the same helpers.

`WorkflowDefinitionMutation` (`src/types/WebviewMessageTypes.ts`) is unchanged: its `address`
may now be INLINE. A projection's `expectedDefinitionRevision` and
`expectedDescriptorRevision` are the **base's** revisions. A projection has no revision of its
own because the parent is the only durable copy.

### Per-client navigation state

- **Host (authoritative):** a new `src/core/orchestration/InlineProjectionRegistry.ts` holds
  `Map<clientId, InlineProjectionStack>`. A stack is a list of frames
  `{ base, inlinePath, committed, pending?, session }`, outermost first (see §2 for `pending`
  and `session`). The client's view address in
  `WorkflowInstanceRegistry.viewAddressRegistry` is the INLINE address of the innermost
  frame, or the base once the stack is empty. While a stack's top frame is uncommitted under
  an unaddressed new workflow, the address stays `null`, as it does for a new workflow today.
  `WorkflowInstanceRegistry.unregisterClient` calls `InlineProjectionRegistry.dropClient`.
  The hosted server only unregisters a client when the last socket for its tag closes
  (`CtrlYokeHostedServer.socketClientTags`), so a stale duplicate socket closing does not
  discard a live projection.
- **Webview (presentation):** `uiStore` gets `inlineFrames: InlineNavFrame[]`, published by
  the host in a new `INLINE_PROJECTION_VIEW` message (§3). Each frame has a breadcrumb label,
  the stashed step-editor draft of the level below it, and the stashed undo stack (§3). The
  webview never derives the address itself. It renders what the host published.

### Open, navigate, close

New typed messages in `src/types/WebviewMessageTypes.ts` and `MESSAGE_TYPES`:

| Message                                             | Effect                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPEN_INLINE_PROJECTION { from, target, pending? }` | `from` is the client's current address (or `null` for a new workflow). `target` is either an existing wrapper segment, or `pending` for a step-editor draft: `{ wrapperFields: { name, color, enabled, onFail }, placement: { afterIndex } \| { finalStep: true } }`. Pushes one frame. Writes nothing (§2). |
| `CLOSE_INLINE_PROJECTION { toDepth }`               | Back (`toDepth = depth - 1`) and breadcrumb jumps. Pops frames. An untouched uncommitted frame is discarded silently.                                                                                                                                                                                        |
| `INLINE_PROJECTION_VIEW` (host → client)            | Frames, breadcrumb, projection snapshot, read-only state, inherited layer.                                                                                                                                                                                                                                   |

Switching workflows (`LOAD_RUN_VIEW` with a lineage address) clears the client's stack
first. Opening is refused when `from` is not the client's current address. This is the same
stale-target check `WorkflowOrchestrator.prepareDefinitionMutation` makes for mutations.

The header shows a breadcrumb in place of the workflow title while frames exist:
`Parent › Step 3 › Step 2`. Labels come from `src/utils/InlineWorkflowSummary.ts` and
`src/utils/FinalStepLabels.ts` for `finalStep`. Back sits on the left. In the hosted browser,
`src/ui/webview-react/navigation/route.ts:Route` gets an `inline` parameter holding
`inlinePathKey`. `READY`'s `preferredViewAddress` (validated in
`DashboardMessageRouter.ts`) accepts the INLINE arm. The host then reopens the committed
chain from the base, or falls back to the base when the path no longer resolves.
Uncommitted frames are not restorable after a reload, which matches "untouched means
discarded".

## 2. Lazy creation and the one authoritative commit

### Decision: no projection lineage on disk

**The projection is an in-memory, per-client session. It never becomes a draft lineage.**
The plan's justification for a lineage was that "every editor surface addresses a
`WorkflowViewAddress`". That is true, but the surfaces need two different things:

- **Keying UI state by address.** This covers most of the ~170 sites: dropdown highlight,
  revision bookkeeping, `editorTargetKey`, invalidation fan-out. The INLINE arm is itself a
  `WorkflowViewAddress`, so these keep working with no file.
- **Resolving the address to a definition on disk.** There are only four places:
  `RunViewPublisher.resolveAddressFilePath` (snapshot and identity),
  `DashboardSettingsSync.sendWorkflowPropertiesToSettings` (properties),
  `WorkflowOrchestrator.getExecutionPreview` (preview, via `getViewFilePath`) and
  `PromptEditorSupportService.resolveViewedWorkingFilePath` (prior-context preview and token
  counts). Two of these fall back to the client's bound instance queue. For a projection that
  would silently be the **parent's**, so all four need a projection branch whichever design
  is chosen.

The plan already requires the in-memory path. Opening writes nothing, but an existing
committed inline definition must render, show properties, preview and complete before its
first edit. Once those four surfaces serve the projection from memory, a disk mirror only
adds problems:

- a second copy with its own `definitionRevision` to keep in step with the parent;
- a write order that has to be enforced: parent first, mirror second, rollback on failure;
- filters in the catalog, dropdown, startup auto-load, history listing and search, trash,
  `WorkflowRunSelector`, scheduler and MCP `global_status`;
- a startup sweep, plus a window in which CLI and MCP readers in other processes can see
  the mirror.

Since every edit commits to the parent at once, a session holds no state that would be lost
on disconnect, and any committed chain can be rebuilt from base + path.

The four surfaces read through one port, `ViewDefinitionSource`, on the orchestrator:

```ts
getViewDefinition(clientId): {
  definition: WorkingFile | PromptFile;  // projection: projected, never settings-backfilled
  address: WorkflowViewAddress;
  definitionRevision: number;            // projection: the base's
  sourceDefinitionPath?: string;         // projection: the top-level parent's (D13)
  trustIdentityPath?: string;            // projection: the top-level parent's (I2)
  inheritedLayer?: InheritedWorkflowLayer; // projection only (§3)
} | null
```

Each surface asks for this instead of calling `getViewFilePath` and reading the file. For
DRAFT and RUN addresses it reads the file exactly as today.

### The session

`src/core/orchestration/InlineProjectionService.ts` owns the frames' `session`s. A session
holds:

- `queue`: a `PromptQueue` with no working file. Edits reuse every topology, reference-shift
  and parallel-group rule unchanged. `WorkingFileManager.writeQueueState` already returns
  early without a path, so the queue persists nothing.
- `authoredBase`: the authored wrapper subtree it was projected from.
- `baseRevision`: the base's revisions at load.

It is projected with `projectInlineDefinition(authored)` in a new pure module,
`src/core/InlineProjection.ts`, which builds on
`src/core/InlineWorkflowNormalizer.ts:normalizeInlineWorkflowDefinition`. That gives flat
steps plus `parallelGroups` and positional `_runtime.stepId`s from `withPositionalStepIds`.
No `populateSettingsDefaults` is applied, so every key on the projection is one the author
wrote.

The inverse, `toAuthoredInlineDefinition(promptFile, original)`, does four things:

- nests `parallelGroups` back into `parallel:` entries;
- strips all `_runtime` (`src/utils/InlineWorkflowDefinitionWalker.ts:stripInlineDefinitionRuntime`);
- keeps explicit `null`s;
- emits the shorthand form again when `original` was shorthand and the result still fits it
  (one queue step, no `finalStep`, only shorthand root keys). This keeps an MCP lane a lane
  for `src/utils/McpWorktreePresetResolver.ts:inlineLaneParts`.

`replaceInlineWrapper(topLevelWrapper, path, authored)` rebuilds the outermost wrapper with
the subtree at `path` replaced. It is pure, so Phase 4 reuses it (§6).

### Mutation dispatch

Every definition mutation in `WorkflowOrchestrator` currently repeats
`if (!mutation || mutation.address.kind !== RUN) { instance path } else { applyRunAddressedMutation(...) }`.
This covers `updatePromptInQueue`, `updateStepColorInQueue`, `updateStepsInQueue`,
`insertWorkflowStepAfterIndex`, `updateFinalStepInQueue`, `deletePromptFromQueue`,
`reorderPendingPrompts`, `syncStepsForUndoRedo`, `updateWorkflowName`,
`updateWorkingFileProperties`, the append paths and the parallel-group operations. Replace the
repeated branch with one helper:

```ts
private dispatchDefinitionMutation<T>(mutation, clientId, arms: {
  draft: (instance: WorkflowInstance) => Promise<T>;
  run: (runAddress, mutation) => Promise<T>;         // today's applyRunAddressedMutation call
  inline: (queue: PromptQueue) => Promise<T>;        // edit applied to the session's queue
}): Promise<T>
```

The `inline` arm calls `InlineProjectionService.applyEdit(clientId, mutation, arms.inline)`.
A method without an `inline` arm does not compile. Methods that must never act on a
projection pass `refuseInline(operation)`. `prepareDefinitionMutation` gets an INLINE
branch: the address must equal the client's top frame, and the revisions are reconciled
against the base. `DashboardSettingsSync.handleUpdateWorkflowProperties` must skip
`ensureEphemeralWorkingFile` for an INLINE address (or a client with open frames). That call
would otherwise seed a working file on the parent's instance for a property meant for the
projection.

### The commit, step by step

Definition mutations already reach `InlineProjectionService.applyEdit` through
`DashboardMessageRouter`'s shared `routeQueue`. Some handlers there are fire-and-forget,
though, so the service also chains its commits per base address
(`Map<baseKey, Promise<void>>`). Revision checks stay the cross-process guard:

1. **Stage.** Clone `session.queue`'s definition, then run the edit on `session.queue`. A
   throw here (for example an index error) restores the clone and returns the error.
2. **Serialize.** Call `toAuthoredInlineDefinition(queue.getWorkflowFile(), authoredBase)`.
   Then fold upward through the uncommitted frames (below) and build the new top-level
   wrapper with `replaceInlineWrapper`.
3. **Commit one parent mutation** at the base, through the existing routes:
   - Existing wrapper, DRAFT base: `instance.replaceStep(index, wrapper)` or
     `updateFinalStepInQueue` on the client's bound instance. This is the parent draft
     instance, which stays bound while frames are open. Revisions are checked as
     `prepareDefinitionMutation` does for drafts:
     `src/core/orchestration/DraftRevisionPrecondition.ts:readDraftAtRevisions`, then
     `instance.expectDefinitionRevision`.
   - Existing wrapper, RUN base: `applyRunAddressedMutation(base, clientId, baseRevision, live, static)`,
     with `instance.replaceStep` live and
     `WorkingFileManager.updateStepAtRun(..., { replace: wrapper }, ...)` or
     `updateFinalStepAtRun` static. The pre-checks match the RUN branch of
     `prepareDefinitionMutation`: `RunContinuationService.validateContinuationTarget`, then
     `src/core/orchestration/RevisionPrecondition.ts:assertDefinitionRevision`. The descriptor
     revision is checked only where the draft path already checks it.
   - New wrapper (lazy creation): `insertWorkflowStepAfterIndex` at the placement, or
     `updateFinalStepInQueue`, through the same draft/run split.
4. **Re-resolve and check mutability under the write.** The mutator callback (the run
   static path's `mutateRunDefinition`, or the queue's operation lock for a draft) resolves
   the level-1 segment by `stepId` against the definition it is about to write. It throws if
   the segment is gone, is no longer an inline workflow step, or fails
   `src/core/StepIdentity.ts:assertStepMutable(wrapper, "edit")`. Started steps never move
   (`assertStartedStepPositionsPreserved`), so a pending wrapper's index is stable for the
   rest of the write.
5. **Publish only after success.** Set `authoredBase` and `baseRevision` from the write
   result and send `INLINE_PROJECTION_VIEW` to this client. Then call `refreshLinkedViewers`:
   other sessions whose `(base, path prefix)` overlaps are re-projected, and the parent's own
   viewers are already refreshed by `applyRunAddressedMutation` and the draft broadcast.
6. **On failure** (revision conflict, started wrapper, lost wrapper): restore the clone,
   re-project from the parent's current content, and reply
   `INLINE_PROJECTION_COMMIT_FAILED { requestId, reason }`. The webview keeps the rejected
   input in the step editor or properties field that produced it, with a banner ("The parent
   workflow changed; this edit was not saved. Retry"). It is never re-applied silently.

### Lazy creation

A frame opened with `pending` is uncommitted. Its session starts from `{ steps: [] }`, and
its `pending` holds the wrapper fields and placement captured from the level-above step
editor when **New inline workflow** was pressed. Nothing is written on open.

The first edit at level _k_ runs one commit that covers the chain from the top down:

- If the top level has no working file, which happens only when the base is a new
  unaddressed workflow, call `WorkflowOrchestrator.ensureEphemeralWorkingFile` on the bound
  instance first. This is the existing path at `DashboardSettingsSync.ts:676`. Every frame's
  base then becomes the new DRAFT address.
- Fold upward from level _k_. For each uncommitted frame _j_ from _k − 1_ down to 1, insert
  level _j + 1_'s wrapper (`{ ...pending.wrapperFields, type: "workflow", workflow: authored }`)
  at its placement into level _j_'s authored definition, which is `{ steps: [] }` if level
  _j_ is itself uncommitted. Level 1's wrapper is inserted into the top-level definition as
  the one parent mutation of step 3.
- Frames 1.._k_ become committed. Each pending wrapper gets its real segment: the stepId the
  insert returned at level 1, positional keys below. Frames below _k_ do not exist, because
  you cannot be at level _k_ with deeper frames open.
- The host returns, per frame, the committed segment. The webview turns the stashed
  step-editor draft of each newly committed level into an edit of the added step, as **Add
  step** does today.

This gives one parent write, one revision bump, and one undo entry per ancestor frame (§3). A
name-only first edit stores `workflow: { name, steps: [] }`. Working-file loads must accept
it (see Risks): today an empty inline definition is a load-time error ("No steps found"), and
the projection commit must survive a restore or reload of its own draft.

## 3. Inherited values, undo/redo, read-only and unavailable parents

### Inherited-values panel

`InlineProjectionService.inheritedLayer(frame)` walks the base's authored root down the path,
level by level, and returns for each inheritable key the value the child would get from its
ancestors, with the ancestor that supplied it. It reads the parent's working root minus
`_runtime.settingsDefaultedKeys`, so a backfilled setting shows as "from settings" and not
"from parent". It uses the same layering as
`src/utils/InlineSubWorkflowMaterializer.ts:materializeInlineSubWorkflow`, over the keys in
`INLINE_INHERITED_EXECUTION_KEYS`: the `isPriorContextRunSource` exception, `maxSteps`, `vars`
and the parent's effective `trustedExternalRoots`. To keep the two from drifting, extract the
per-level layering from `materializeInlineSubWorkflow` into a shared
`layerInlineRoot(parentRoot, childRoot)` and call it from both.

The payload rides on `INLINE_PROJECTION_VIEW` and on the `WORKFLOW_PROPERTIES` push. In
`src/ui/webview-react/store/settingsStore.ts`, every `getEffective*` resolver gets a middle
layer: `workflowProperties.x ?? inheritedLayer.x ?? globalSettings.x`. Two exceptions:

- **Worktree.** An omitted `worktree` shows "Parent's checkout", not
  `globalSettings.worktree`. This follows `src/utils/WorktreeResolution.ts:inheritsParentExecutionRoot`.
- **`trustedExternalRoots`.** It is shown read-only as the parent's set (I2).

Clear sends the key in `clearedWorkflowProperties` and removes the inline override; it never
writes the inherited value. The "differs from default" checks in
`WorkflowPropertiesPanel.tsx` compare against the inherited layer when one is present.

### Undo/redo

Undo is client-side today. zundo snapshots `steps`, `parallelGroups`, `finalStep` and
`undoWorkflowProperties` in `src/ui/webview-react/store/workflowStore.ts`, and
`src/ui/webview-react/utils/undoRedoSync.ts:postUndoRedoSync` sends `UNDO_REDO_SYNC`. The
history is cleared when the address changes (`preserveUndoHistory` in
`inboundMessageRouter.ts`). The design keeps this model:

- **Inside a projection.** The projection's frame is its own undo epoch. Every successful
  commit is one zundo entry, as for a top-level edit, and edits are not coalesced. Undo and
  redo send `UNDO_REDO_SYNC` with the INLINE address. Its `inline` arm runs
  `queue.syncStepsForUndoRedo` and the property and name sync, then commits as in §2. The
  projection then reloads from the commit result, so the projection never keeps a stack that
  diverges from the parent.
- **Ancestor frames.** On open, the webview stashes the level-above frame's zundo
  `pastStates`/`futureStates` and present state. Each commit acknowledgement carries the new
  wrapper at every ancestor level, and the webview appends one entry to each stashed
  ancestor frame: the present state with that wrapper replaced, while the old present moves
  to the past and the future is cleared. On Back the stash is restored and the host reload
  of the same address keeps it (`preserveUndoHistory` is true for the current address). So
  each projection commit is exactly one undo entry at every level, and undoing in the parent
  replaces the wrapper through the parent's ordinary `UNDO_REDO_SYNC`.
- **Undo never removes the projection's own wrapper from inside it.** Undoing the first edit
  of a lazily created level restores `{ steps: [] }` in place. Removing the wrappers is the
  ancestor's undo entry, which is what the acceptance check describes: one undo at level 1
  removes both wrappers and the top-level draft stays.

### Read-only when the parent step starts

A session is re-resolved whenever its base changes:

- run views through `RunViewPublisher.publishRunRevisionsToViewers` and `invalidateRunViews`;
- resident instances through their queue state events;
- drafts through the draft broadcast.

If the level-1 wrapper `hasStarted` (`src/utils/StepStatusDerivation.ts`), every frame in
the stack becomes read-only. `INLINE_PROJECTION_VIEW.readOnly` carries the reason, and the
`dispatchDefinitionMutation` inline arm refuses edits. The banner links to the exact child
run only when one exists:

- Find the wrapper's `_runtime.childRunRef` and the base descriptor's `childLineages[stepKey]`.
- For a deeper frame, follow that child run's own working file down the remaining segments.
  Stop at the first level with no launched run.

A wrapper that failed or was skipped before launch has no `childRunRef`. Its banner says
"This step ended before its child run started" and has no link. A commit racing the
dispatch fails step 4's `assertStepMutable` and takes the failure path.

### Failed or unavailable parents

Re-resolution closes frames down to the deepest one that still resolves, with a notice, when
any of these happens:

- the base lineage is trashed (`HistoryTrashRepository`) or the base run is deleted;
- a segment no longer names an inline workflow step, for example because another client
  deleted it;
- another client reorders an ancestor level so that a positional segment moves.

To detect the last case, compare the ancestor levels' authored topology with what the
session last saw. Following the moved definition would show a different step under the same
breadcrumb, so the session does not try. If the base itself is gone, the stack empties and
the webview shows its existing deleted-workflow state (`useIsViewingDeletedWorkflow`).

## 4. Allowed actions and filtering

### Host-side enforcement

The dispatch helper's `inline` arm (§2) covers definition mutations. Everything else is
gated in `DashboardMessageRouter`: when the sending client has open frames
(`InlineProjectionRegistry.hasFrames(ctx.clientId)`, which covers the unaddressed
uncommitted case too), a message type outside `INLINE_PROJECTION_ALLOWED_MESSAGES` is
refused with `INLINE_PROJECTION_ACTION_REFUSED`. That allow-list is a typed `const` set in
`DashboardConstants.ts`, keyed by `MESSAGE_TYPES`, and holds:

- definition edits, undo/redo, properties and name;
- completions, execution preview, prompt-editor support and token counts;
- navigation (`OPEN_`/`CLOSE_INLINE_PROJECTION`, `LOAD_RUN_VIEW`, which clears the stack);
- `RUN_INLINE_TEST` and Phase 4's dedicated Extract/Copy/Refresh handlers.

Ordinary Run/Continue/Re-run, scheduling, Save/Save As/export, history deletion,
duplicate/variant and runtime tools are refused.

The gate exists because the client's bound instance stays the parent's (§2), so an
unguarded Run would run the parent. The webview hides those controls too, but only as
presentation. The `isSystemGenerated` pattern (`uiStore.viewedLineageIsSystemGenerated`,
`useIsSystemGeneratedWorkflow`) is the precedent: add `useIsViewingInlineProjection`.

### Startup sweep and filters

Projections have no disk state, so **no sweep and no listing filters are needed for them**.
Filters are needed for **test-run lineages** (§5), which do exist on disk:

- `src/core/orchestration/RecentWorkflowCatalog.ts`: excluded from the dropdown. The
  projection's run panel lists them instead.
- `src/core/orchestration/WorkspaceSessionManager.ts`: skipped by startup auto-load, as
  `isSystemGenerated` is at line 248.
- `src/core/orchestration/WorkflowRunSelector.ts:selectorNamesLineage`: no name or slug
  match. An exact key still works for `ctrlyoke history`.
  `AddressedPriorContextResolver` refuses a `testRunOf` lineage as a `priorContext: { workflow, run }`
  source, because test runs are not prior-context sources.
- History listing and search (`HistorySearchService`, CLI `history`): hidden by default and
  shown in the projection's run panel.
- `WorkflowScheduler`: refuses to schedule them.
- Trash: a test lineage cascades with its root parent. This extends the tree collection in
  `HistoryTrashRepository`'s `trashLineage` and `moveLineageTree`
  through the new index (§5). Single test runs are deletable from the run panel.

## 5. Test run, history, checkout, parent scope, Dry Run, hosted routing

### Test run (I4)

`RUN_INLINE_TEST { address: INLINE, expectedDefinitionRevision }` is handled by a new
`src/core/orchestration/InlineTestRunLauncher.ts`:

1. **Committed version only.** Refuse if the frame is uncommitted, read-only, or if
   `expectedDefinitionRevision` is not the base's current revision, which means a commit
   failed or is in flight. Read the wrapper chain from the parent's current definition, not
   from the session. This tests what the parent actually committed.
2. **Materialize through every level.** Fold `materializeInlineSubWorkflow` from the base's
   authored root (its working root minus `settingsDefaultedKeys`) down the path. At each
   level, use the level above's materialized definition as `parent` and the position label
   from `getInlineSubWorkflowPosition`. The result is what a real launch would get, using
   the same function. VS Code has no host vars.
3. **Allocate the test lineage** (below) and load with
   `WorkflowInstance.loadFromMemoryOrThrow(definition, displayName, { parentDefinition, launchContext })`:
   - `parentDefinition`: the top-level parent's `sourceDefinitionPath`, `sourceCheckoutRoot`
     and `trustIdentityPath` (`InlineParentDefinition`, D13 and I2).
   - `launchContext`: the I11 placement and the reference scope below.
   - **No `parentRun`.** A test never continues or modifies the parent run.
4. Execute through the normal executor. Child runs that the test launches get the test run as
   their ordinary immediate parent, with their own child lineages under the test lineage.

### Test history (`testRunOf`)

These fields are added to `WorkflowLineageDescriptor` (optional and additive, no format bump,
as with `childLineages`):

```ts
/** On a test lineage: the root lineage and inline path it tests (I4). */
testRunOf?: { workflowKey: WorkflowKey; inlinePath: string /* inlinePathKey */ };
/** On a root lineage: its test lineages, keyed by inlinePathKey. */
testRunLineages?: { [inlinePathKey: string]: WorkflowKey };
```

The root is the base's lineage, which may itself be a child lineage. The path key never
includes a client or projection identity. Generalize
`WorkflowLineageRepository.resolveChildLineage` into an indexed lookup-or-allocate shared by
both indexes:

- the same lock order (parent descriptor lock outermost);
- the back-link check;
- index publication without a `revision` bump;
- the same process-local recovery for incomplete allocation.

`createLineage` writes `testRunOf` in the first descriptor write. Runs follow `runs.maxRuns`
through normal pruning, and runs show **Test run** in the projection's run panel.

The start reservation reuses `src/core/orchestration/ChildLineageReservation.ts`: a live or
paused test run of the same path refuses a second one and names it.

MCP `global_status` (`src/core/orchestration/GlobalWorkflowStatusService.ts`) adds an
optional `testRunOf` to `GlobalWorkflowStatusRow` and a wording entry in
`MCP_GLOBAL_STATUS_WORDING`. The resulting label is "Test run of <root name> › <breadcrumb>".

### Isolated checkout (I11)

`resolveTestRunPlacement(materialized, frame)` in the launcher classifies the materialized
child with `src/utils/InlineSubWorkflowMaterializer.ts:classifyInlineChildWorktree`. It then
applies the plan's three rules.

| Child placement            | Test placement                                                                                                                                                                                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Own managed worktree       | A fresh managed worktree with that config's resolved `base`/`setup`, forced to `merge: false, keep: true`.                                                                                                                                                       |
| Own named worktree         | A fresh managed worktree with the named one's `base`/`setup`. The named worktree is never reused.                                                                                                                                                                |
| Inherits parent's worktree | If the base is a RUN whose worktree branch still exists (its `_runtime.worktree`), branch from that tip. Otherwise branch from the parent's configured `base`, or the default branch. Use the parent worktree's `setup` either way. Always non-merging and kept. |
| Workspace checkout         | Explicit confirmation through `ctx.interactionPort`, naming the checkout. Declining cancels the test.                                                                                                                                                            |

An unresolvable base refuses the test with a message naming it. The worktree is created
through `src/core/orchestration/WorktreeManager.ts:ensureManagedWorktree` under the test
run's own identity. The parent's lease or live checkout is never touched.

**Descendant isolation.** A new `ChildRunLaunchContext.testIsolation?: true`
(`src/types/SubWorkflowTypes.ts`) is inherited by every descendant launch. Under it:

- `worktree: false` and inherited placement resolve to the test root's execution checkout,
  never the workspace;
- a named worktree becomes a fresh managed one;
- `merge` is forced to `false`.

The hook is `SubWorkflowStepRunner`'s preflight, which already classifies placement.

### Parent scope for a Test run (I9)

A reference scope exists only when the frame is level 1 and its base is a RUN address. Only
then is the immediate parent an actual run. Its scope is computed with
`src/core/SubWorkflowLaunchContext.ts:computeParentLaunchScope` for the wrapper's position in
that run, at test launch. The test stores it as a new
`launchContext.referenceParent: { workflowKey, runRef, scope }`, which is not `parentRun`, so
nothing treats the test as that run's child. `AddressedPriorContextResolver.resolveParent`
uses `referenceParent` only when the manifest has no `parentRun` and the lineage has
`testRunOf`, and applies the same `RunReadCutoff`.

In every other case the scope is unavailable:

- a draft base;
- a level ≥ 2 frame (its immediate parent is a projection, so the outer ancestor's timeline
  is never substituted);
- a `finalStep` wrapper of a pass with no boundary yet.

If any step of the materialized definition contains a `$parent:` selector or `{ parent }`
prior context (`src/utils/FileReferenceParser.ts:parseInlinePriorContextRefs` with
`isParentPriorContextRef`), the launcher warns before testing. A step that actually requests
parent output then fails with `PARENT_OUTPUT_UNAVAILABLE_MESSAGE`, as in a parentless run.

### Nested Dry Run

`WorkflowOrchestrator.getExecutionPreview` gets an INLINE branch. It previews the
materialized chain from step 2 of the Test run through
`src/core/ExecutionPreviewService.ts:build`, with the top-level parent's source and trust
paths and the I11 placement in place of the real one. Dry Run in a projection therefore shows
what Test run would do, and creates no worktree (`previewExecutionWorkspace` only). `$parent:`
tokens keep `PARENT_OUTPUT_PREVIEW_NOTE`.

In the parent's Dry Run, `DryRunModal.tsx:NestedWorkflowPreview` gets an **Edit inline
workflow →** action on each nested entry whose step is still mutable. It sends
`OPEN_INLINE_PROJECTION` for that entry's path. The preview's step entries carry the
segment, which is additive to `InlineChildPreview`.

### Hosted routing and multi-client cases

- Sessions are per `clientId`. The panel and each browser tab can be at different depths, or
  at the same wrapper. Each has its own session; commits serialize in the route queue and
  `refreshLinkedViewers` re-projects the others.
- Back, close or disconnect on one client touches only that client's stack (`dropClient`).
  Every reply goes through `ctx` (`src/ui/DashboardClientContext.ts`), never a "current
  client".
- A commit acknowledgement and `INLINE_PROJECTION_VIEW` are sent only to the committing
  client and to clients whose current address matches. This is the same address-scoped
  fan-out `RunViewPublisher` uses.
- Test runs are ordinary runs of the test lineage. Any client viewing the same projection
  path sees them in its run panel through `LOAD_RUN_SUMMARIES` on the test lineage key.

## 6. The step editor after the change, and Phase 4 seams

`src/ui/webview-react/components/editor/SubWorkflowStepFields.tsx` and `StepEditor.tsx`:

- **Source switch.** `SubWorkflowFormBar` keeps `FORM_OPTIONS` (File | Inline). The Inline
  form drops `INLINE_KIND_OPTIONS` (prompt/script) and `INLINE_WORKTREE_OPTIONS`. Worktree
  becomes a root property edited in the projection's properties panel. On Fail, name,
  colour and enabled stay.
- **Inline, empty:** a **New inline workflow** button sends `OPEN_INLINE_PROJECTION` with
  `pending`. The webview stashes the step-editor draft in the frame and restores it on Back,
  unchanged unless a commit turned it into the added step.
- **Inline, defined:** a new `InlineWorkflowSummaryCard` showing step count, harness,
  worktree and `finalStep`, built from `src/utils/InlineWorkflowSummary.ts`, with **Edit
  inline workflow →**. When the wrapper has started, the card shows the child-run link
  instead (§3).
- **Remove** the `isMultiStepInline` read-only branch (`StepEditor.tsx`, "Multi-step inline
  workflows are read-only here"). Also remove the prompt and script editing of a wrapped
  step: `getEditorContentKind`'s inline cases, and `editorStore.subWorkflowInline`'s `kind`,
  `worktree` and `preserved`. `InlineSubWorkflowEditorShell`
  (`src/ui/webview-react/utils/subWorkflowStepProperties.ts`) becomes
  `{ definition?: AuthoredInlineWorkflowDefinition }`, preserved as authored on save. Every
  inline form, the legacy single-step one included, opens in the projection. The serializer
  keeps the shorthand when possible (§2).
- Typed-path validation (cleanup 6, queued as round 10 step 4) stays on the File form. If
  that step has not landed, it moves into round 12 step 3.

**Phase 4 needs these seams from Phase 3:**

| Seam                                                                     | Phase 4 use                                                                                             |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `InlineProjectionService.commitWrapper(base, path, authored, expected)`  | Copy from existing, Inline a copy and Refresh write a `buildInlineCopy` result through the same commit. |
| `replaceInlineWrapper` / `resolveInlineWrapper` (pure)                   | Extract replaces `workflow` with a path at any depth, revision-checked.                                 |
| `inheritedLayer` in authored-only mode (`settingsDefaultedKeys` dropped) | I12's bake-in of missing inherited keys and vars.                                                       |
| `InlineWorkflowSummaryCard` action slot                                  | **Extract to file…**, **Refresh from <source>**, **Copy from existing…**.                               |
| `INLINE_PROJECTION_ALLOWED_MESSAGES`                                     | Add Extract/Copy/Refresh's dedicated messages.                                                          |

Per the phasing rule, Phase 3 ships none of Phase 4's buttons, not even disabled ones.

## 7. Implementation breakdown

Three rounds. Every step ends with `npm test` green and its own tests. "Cross-layer" means the
step touches `src/types/` contracts plus host and webview.

### Round 11: host projection core

1. **Address and dispatch contracts** (cross-layer, behaviour-neutral).
   - Add `InlinePath`, the INLINE arm, `WorkflowLineageViewAddress`, `inlinePathKey` and
     `parseInlinePathKey`, and `STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR`.
   - Update `sameViewAddress`, `describeViewAddress` and the webview `viewAddress.ts`.
   - Audit every `WORKFLOW_VIEW_ADDRESS_KIND` site so INLINE takes the restrictive path.
   - Add `dispatchDefinitionMutation` to all mutation methods; their `inline` arm throws
     "not available yet".
   - Tests: address equality and path-key round trip, a dispatch unit test per method, and
     the existing suite unchanged. Depends on nothing.
2. **Pure projection helpers** (host-only).
   - `src/core/InlineProjection.ts`: `projectInlineDefinition`, `toAuthoredInlineDefinition`
     (shorthand preservation, explicit null), `resolveInlineWrapper`, `replaceInlineWrapper`.
   - Extract `layerInlineRoot` from `materializeInlineSubWorkflow`.
   - Tests: round trip of `src/test/fixtures/prompts/inline-authored.ctrlyoke.json` at every
     depth, parallel and `finalStep` paths, shorthand kept and lost, materializer
     unchanged. Depends on 1.
3. **Sessions and the authoritative commit** (host-only).
   - `InlineProjectionRegistry` and `InlineProjectionService` with open, close, `dropClient`
     and `applyEdit`.
   - The `inline` arms, the INLINE branch of `prepareDefinitionMutation`, and the
     `DashboardSettingsSync` guard.
   - The `ViewDefinitionSource` port for the four surfaces.
   - The router gate and `INLINE_PROJECTION_ALLOWED_MESSAGES`.
   - Tests: edits at depth 1 and 2 on DRAFT and RUN bases, read back from disk with anchors
     and revisions; conflict; started wrapper; a stale INLINE message after Back is refused;
     Run is refused while frames are open. Depends on 2.
4. **Lazy creation** (host-only).
   - `pending` frames, the folded first commit including `ensureEphemeralWorkingFile`, and
     per-frame segments in the acknowledgement.
   - Working-file loads accept an empty inline definition with a diagnostic, while
     authored-file load and launch keep "No steps found".
   - Tests: the "Lazy creation" acceptance items on the host side (untouched chain writes
     nothing; edit at level 2 and level 3; name-only first edit). Depends on 3.
5. **Re-resolution, read-only and unavailable parents** (host-only).
   - `refreshLinkedViewers`, the read-only switch with the exact child-run link,
     close-to-deepest-valid, foreign reorder detection, and base deletion.
   - Tests: parent dispatch while open, failed-before-launch, trashed base, two sessions on
     one wrapper. Depends on 3.

### Round 12: dashboard editing

1. **Projection view and inherited layer** (cross-layer).
   - The `INLINE_PROJECTION_VIEW` and `INLINE_PROJECTION_COMMIT_FAILED` contracts;
     `inheritedLayer` and its `WORKFLOW_PROPERTIES` payload.
   - Inbound router handling, `uiStore.inlineFrames`, and loading the projection snapshot
     into `workflowStore` as its own epoch.
   - Tests: Vitest store tests and a host snapshot test. Depends on round 11.
2. **Navigation, breadcrumb, undo stash** (UI-only, plus route plumbing).
   - Header breadcrumb and Back, `CLOSE_INLINE_PROJECTION`, and `route.ts` `inline`.
   - `READY` `preferredViewAddress` with INLINE: a small host change in
     `DashboardMessageRouter`.
   - zundo stash and restore, and ancestor entry appends.
   - Tests: Vitest for nested edit then undo at each level, and for "one undo at level 1
     removes both wrappers". Depends on 1.
3. **Step editor** (UI-only).
   - The Source switch, `InlineWorkflowSummaryCard`, and New/Edit inline workflow.
   - Remove the multi-step read-only branch and the wrapped prompt/script and inline
     worktree controls; shrink `InlineSubWorkflowEditorShell`.
   - Tests: editor tests for draft, queue and `finalStep` wrappers, and the stashed draft
     restored on Back. Depends on 1.
4. **Properties panel and restricted controls** (UI-only).
   - `getEffective*` middle layer, "Parent's checkout", read-only `trustedExternalRoots`,
     and Clear semantics.
   - `useIsViewingInlineProjection` hides Run/Save/Schedule and shows Test run (wired in
     round 13). Banners for read-only and commit failure.
   - Tests: Vitest. Depends on 1.
5. **Hosted routing and Dry Run** (cross-layer).
   - Multi-client integration tests: panel plus two tabs at different depths and the same
     wrapper, disconnect, duplicate-socket close, reconnect restore.
   - The INLINE branch of `getExecutionPreview`, and the Dry Run modal's **Edit inline
     workflow →**.
   - Docs: `docs/workflows/sub-workflow-steps.md` (editing) and `docs/guide/dry-run.md`, plus
     `CHANGELOG.md`. Depends on 3 and 4.

### Round 13: Test run

1. **Test lineages** (host-only).
   - `testRunOf` and `testRunLineages`, and the generalized indexed resolve under the
     parent lock.
   - Cascade trash and restore, and every filter in §4. The `global_status` row field and
     wording.
   - Tests: a sibling of `src/test/unit/ChildLineageLifecycle.test.ts`, plus selector,
     catalog and history filters. Depends on round 11.
2. **Launcher and materialization** (host-only).
   - `InlineTestRunLauncher`: committed-version check, chain materialization,
     `loadFromMemoryOrThrow` with `InlineParentDefinition`, reservation, and refusing
     definition edits on test lineages.
   - Tests: a nested test resolves inherited keys through two levels; a dirty or failed
     commit is refused; the parent run is unchanged. Depends on 1.
3. **Isolated checkout (I11)** (host-only).
   - `resolveTestRunPlacement`, `testIsolation` inheritance in `SubWorkflowStepRunner`
     preflight, workspace confirmation, and the unresolvable-base refusal.
   - Tests: never merges, never reuses a named worktree, branches from the parent run's tip
     or `base`, descendants stay isolated, Dry Run creates none. Depends on 2.
4. **Test parent scope** (host-only).
   - `launchContext.referenceParent` and its resolver path, and the pre-test warning.
   - Tests: the Parent scope acceptance items (valid direct-parent output during a Test
     run, nested test without an intermediate run, draft base). Depends on 2.
5. **Test run UI** (cross-layer).
   - `RUN_INLINE_TEST`, Run labelled **Test run** in a projection, and the run panel's test
     history with **Test run** labels.
   - Opening a test run as a frame (breadcrumb `… › Test run #2`), the confirmations and the
     warning.
   - Docs for Test run and `CHANGELOG.md`. Depends on 1–4 and round 12.

## 8. Risks and open questions for Nathan

1. **Amendment A (below): no on-disk projection lineage.** This is the main departure from
   the plan. Needs a yes or no before round 11, step 3.
2. **Empty inline definitions in working files.** They must load as a diagnostic, not a load
   failure, or a name-only first edit makes its own draft unloadable after a reload. The
   pass-6 decision keeps the load-time error for authored files and launch. Confirm the
   split: working files are tolerant, authored files and launch are strict.
3. **Undo inside a projection keeps its own wrapper** (§3). Wrapper creation is undone only
   from an ancestor level. Confirm.
4. **The serializer keeps the shorthand form when it can** (§2). The alternative, always
   writing `steps:`, would quietly turn MCP lanes into multi-step definitions that
   `edit_step` refuses.
5. **A foreign reorder at an ancestor closes deeper frames** rather than following the step
   (§3). It is conservative, since positional segments cannot track foreign moves.
6. **Test lineages are hidden from `ctrlyoke history` by default.** An exact key still
   works. Should a `--include-tests` flag exist? It would be additive.

## Proposed plan amendments

- **A. Projection storage.** Replace "Storage, lifecycle and allowed actions" (a draft
  lineage with `projectionOf: { address, inlinePath, clientId }`, filters and a startup
  sweep) with: "A projection is an in-memory session per client. It has its own view
  address kind (INLINE: base address plus inline path) and serves editor surfaces through a
  `ViewDefinitionSource` port. It writes nothing but the parent. Because every edit commits
  to the parent immediately, a disconnect loses only an untouched or uncommitted chain, and
  a committed chain is rebuilt from base and path. No `projectionOf`, no sweep, no
  projection filters." The filters still apply to test-run lineages (`testRunOf`).
  [Where children appear](../implemented/INLINE_WORKFLOW_DEFINITIONS_PLAN.md#where-children-appear)'s
  "Test-run and projection lineages" becomes "Test-run lineages".
- **B. Undo wording.** "Undo and redo submit the same addressed parent mutation and share
  its history" becomes: each frame keeps its own client undo epoch, and every commit appends
  one entry to each ancestor frame. An undo at any level is one wrapper replacement in the
  parent. Undo inside a projection never removes its own wrapper.
- **C. Test run reference parent.** Name the mechanism: `launchContext.referenceParent`
  (not `parentRun`), only for a level-1 frame on a RUN base.
- **D. Test isolation propagates.** Add `launchContext.testIsolation` as the carrier for "an
  isolated test's descendant launches must not switch back to a real checkout".
