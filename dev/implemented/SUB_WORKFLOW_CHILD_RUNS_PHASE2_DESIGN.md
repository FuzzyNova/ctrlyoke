# Sub-workflow child runs: phase 2 design (storage relocation and tree lock)

**Status:** design note for rounds 2–3 of
`dev/implemented/SUB_WORKFLOW_CHILD_RUNS_REDESIGN_PLAN.md`. The orchestrator folds it into that
plan. Line numbers are from `48aacb096`.

## 0. Round 1 helpers: verified

`src/utils/ChildRunAddress.ts`, `src/types/SubWorkflowTypes.ts:405-427` and the nested
`WorkflowPaths` functions (`:659-864`) behave as documented, and only tests call them. Fix
these before building on them:

- **`listChildRunDirs` (`WorkflowPaths.ts:799`)** tolerates `ENOENT` on `children/` but not
  on the inner `readdir(segmentDir)`. A deleted attempt or a trashed run during a scan then
  throws out of every scanner. Catch `ENOENT` there too.
- **`ChildRunAddress.path`** (`SubWorkflowTypes.ts:421`) should be renamed `child` so it is
  the narrowed form of `RunAddress` (§2). It has no production users yet.
- **`childAwareRunArtifactStem`** is optional. `runArtifactStem` already falls back to a
  16-hex path hash for a nested path, which is unique and shorter. Its full 64-hex hash also
  lengthens temp-file names on Windows (see §9).
- **`parseTreeWorkingFileAddressFromPath`** checks basenames only, like
  `parseWorkingFileAddressFromPath`. Callers given an untrusted path (the MCP
  `CTRLYOKE_WORKING_FILE`) must rebuild the path with `childRunDir`, which checks
  containment.
- **`childDefinitionAnchorLayout`** gives `<anchors>/<key>/<runRef>/children/<seg>/<n>.json`.
  This cannot collide with the parent's `<anchors>/<key>/<runRef>.json` (one is a file, the
  other a directory). But `definitionAnchorLayout` itself still returns `undefined` for a
  nested path, and `RunDefinitionAnchor.ts:315` turns `undefined` into `{ trusted: true }`
  (`:780` writes with no anchor). Until that changes, a relocated child in workspace mode
  would be silently trusted. That is why step 1 makes anchors tree-aware before anything is
  relocated.

## 1. Inventory: consumers of a child's `{workflowKey, runRef}`

Disposition key: **P2** converts in phase 2 (it must keep working with relocated children).
**P2-del** is deleted in phase 2. **P3** is left inert in phase 2 and rewritten or removed in
phase 3. "Inert" means it only ever sees top-level lineages once nothing creates child
lineages.

### Engine and storage

| Consumer                                                                                                                                                                                                  | What it does with the identity                                                                                                                                                              | Disp.                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `SubWorkflowStepRunner.ts:450-465` (`persistRuntimeMetadata`, `announceSubWorkflowChildLaunch`)                                                                                                           | Writes `_runtime.childWorkflowKey/childRunRef` on the step, or on the single finalStep slot (`runtimeIndex = steps.length`, so each pass overwrites the last); pushes them to the dashboard | P2: §3 record                                  |
| `SubWorkflowStepRunner.ts:470-490, 520-545` (`recordSubWorkflowSettlement`)                                                                                                                               | Puts `childWorkflowKey/childRunRef` in `SUB_WORKFLOW_SETTLED`                                                                                                                               | P2: `child` entry                              |
| `SubWorkflowStepRunner.ts:357, 1068` `resolveRecordedChildRun` (D6)                                                                                                                                       | Reads `_runtime` key/ref and the manifest, and checks `manifest.parentRun` against this step                                                                                                | P2: by record + path                           |
| `SubWorkflowStepRunner.ts:463-468` → `OutputHistoryManager.hasSubWorkflowSettlement` (`:392`) → `RunMetadataScanner.ts:157-164`                                                                           | Matches a settlement by child key and ref                                                                                                                                                   | P2                                             |
| `SubWorkflowSettlements.ts:39` `subWorkflowChildKey`, `:46` `linksChild`, `:60` `hasNoChildRun`                                                                                                           | `[key, ref]` pair as identity                                                                                                                                                               | P2                                             |
| `SubWorkflowLauncher.ts:162` `readCompletedChild`, `:188` `launch`, `:243-262` `startChild` resume branch                                                                                                 | `runFilePath`/`manifestPath(key, ref)`, a `parentRun` check, and `executeContinuationAtRun(key, ref)`                                                                                       | P2                                             |
| `SubWorkflowTypes.ts:33-83, 279-283` (`SubWorkflowCompletedChildRequest`, `resumeChildRun`, `SubWorkflowHandle.workflowKey/runRef`)                                                                       | Host contract                                                                                                                                                                               | P2: `RunAddress`                               |
| `WorkflowInstance.ts:2125` `childLineageOptions` → `ChildLineageReservation.reserveChildLineage` → `RunnerLockCoordinator.reserveLineage` (`:104`)                                                        | Allocates or reserves the child lineage and its runner lock (the Test run branch shares this path)                                                                                          | P2-del (child half); Test runs keep it         |
| `WorkflowInstance.ts:3092` `executeContinuationAtRun`, `:3127` `directChild`, `:3157` `claimChildRunForContinuation`, `:7424-7441` `restoredParentRun`                                                    | Continues a child by key/ref; claims the child lineage's lock                                                                                                                               | P2: `RunAddress`; claim → tree lock            |
| `WorkflowInstance.ts:1713` `resolveHistoryFilePath`                                                                                                                                                       | Builds the history path from queue `workflowKey/runRef`                                                                                                                                     | P2                                             |
| `WorkingFileManager.ts:1058` `createChildLineageDraftTarget`; `:1143` `promoteToNewRun(parentRun, …)`; `PromptQueue.ts:2686` `promoteToNewRun`                                                            | Child draft in its own lineage; promotion with `parentRun` in the manifest                                                                                                                  | P2: child publish (§8 step 5)                  |
| `WorkingFileManager.ts:1338` (`seedNewRun` re-run refusal, `parentLineage`), `:1356` (imported child refusal)                                                                                             | Re-run refusals                                                                                                                                                                             | P2-del                                         |
| `PromptQueue.ts:1040` `isCancelledChildRunStep`                                                                                                                                                           | Checks `_runtime.childRunRef` presence                                                                                                                                                      | P2: record presence                            |
| `TimelineRecorder.ts:65,102` (`initializeRunAt` `parentRun`); `RunMaterializer.ts:46,155`; `RunBundleImporter.ts:217`                                                                                     | Writes or copies manifest `parentRun`                                                                                                                                                       | P2: not written for relocated children         |
| `OutputHistoryManager.ts:373` `getHistoryFilePath`, `:382` `readRunManifest(key, ref)`                                                                                                                    | Path builders called with child identity                                                                                                                                                    | P2: `RunAddress` overloads                     |
| `OutputHistoryManager.ts:1508-1528, 1538` `resolveAncestorRuns`, `:1617` `RunSummary.parentRun`; `RunSummaryCache.ts:115` `resolveParentRun`                                                              | Ancestry from `parentRun` chains                                                                                                                                                            | P2-del                                         |
| `OutputHistoryManager.ts:1807-1821, 1853` `isNeededByResumableParent`, `:2387` `recordsChildRun`                                                                                                          | Retention exception for child lineages                                                                                                                                                      | P2-del (§5 guard instead)                      |
| `OutputHistoryTimelineAdapter.ts:209` (copies `parentRun`), `:376` (settlement → history entry)                                                                                                           | History projection                                                                                                                                                                          | P2                                             |
| `RunLaunchContextReader.ts:92` `readVerifiedLaunchContext`, `:130` `isTestLineage` (`parentLineage` walk), `:158`, `:176` `readRunLaunch`, `:237` `readRunChildLaunch`                                    | Launch context and parent link by key/ref; test isolation via ancestor lineages                                                                                                             | P2: by address; isolation = root's `testRunOf` |
| `RunOutputResolver.ts:412, 1611` `resolveSubWorkflowChildren`, `:916-927, 1078`                                                                                                                           | Opens child manifests by key/ref, recursively; stamps `containingRun`                                                                                                                       | P2                                             |
| `HarnessIntegration.ts:420-428` `readOutputCall`, `:454-455, 488` `renderPriorContextStep`                                                                                                                | Writes `workflowKey=`/`runRef=` into the `$step` metadata block and the `read_output` hint                                                                                                  | P2: add `child=`                               |
| `AddressedPriorContextResolver.ts:184` `resolveParent`, `:277` `resolveParentSource`, `:303` `ownLineageIsTestRun`, `:403` `assertAuthorizedRun`                                                          | `$parent:` from the own manifest's `parentRun`; checks that the parent is a top-level run dir                                                                                               | P2: parent from path                           |
| `SubWorkflowChildLaunchNotice.ts:34`                                                                                                                                                                      | Pushes the identity as dashboard status details                                                                                                                                             | P2                                             |
| `WorktreeManager.ts:2001-2016` (record lookup and `createManagedBranchName`), `WorktreeUtils.ts:303`                                                                                                      | A D4b child's managed worktree record and branch are keyed by its own `{key, runRef}`                                                                                                       | P2 (§7)                                        |
| `WorkflowInstanceRegistry.ts:63` `lineageAddressOf`, `:715-740` (lineage identity, `lineageExecutionOwners`), `:506` `findInstanceForLineage`; `RunLifecycleService.ts:1483` `findResidentInstanceForRun` | A child instance's queue `workflowKey` is a lineage like any other                                                                                                                          | P2 (§2.2)                                      |
| `RunLifecycleService.ts:879` (`assertChildRunContinuable`)                                                                                                                                                | Direct child continue (I7) preflight                                                                                                                                                        | P2: refused (§2.3)                             |
| `RunLifecycleService.ts:1331` `moveEmptiedLineage`                                                                                                                                                        | Moves hidden lineages along (tests only once children are relocated)                                                                                                                        | keep                                           |
| `WorkflowLineageRepository.ts:139` `HIDDEN_LINEAGE_INDEXES.CHILD`, `:770` `resolveChildLineage`, `:980` `isIndexedChildLineage`                                                                           | Child lineage index                                                                                                                                                                         | P2-del                                         |
| `WorkflowLineageRepository.ts:598` `deleteRun` → `:1259` `isReferencedAsPriorContext` (`hiddenLink`)                                                                                                      | Prior-context protection scan                                                                                                                                                               | P2: also scan child run files (§5)             |
| `WorkflowRunSelector.ts:51` `selectorNamesLineage`                                                                                                                                                        | Name never matches a `parentLineage` lineage                                                                                                                                                | P2-del (clause only)                           |
| `HistoryTrashRepository.ts:102` `ChildLineageDeleteError`, `:580` `assertNotIndexedChildLineage`, `:559` `collectTrashableDescendants`                                                                    | Child delete rules and cascade                                                                                                                                                              | P2-del (child half); cascade stays for tests   |
| `HistoryRunDocumentBuilder.ts:119-127`                                                                                                                                                                    | Indexes child key and ref as search text                                                                                                                                                    | P2                                             |

### MCP

| Consumer                                                                                                                                                 | What it does                                                                                                                                          | Disp.                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `mcp-server.ts:2953` `requireRunAddress`, `:3089` `resolveRun`                                                                                           | The attached run is `parseWorkingFileAddressFromPath(CTRLYOKE_WORKING_FILE)`. A nested path parses to `undefined`, so every tool fails inside a child | **P2, blocking**               |
| `mcp-server.ts:2974` `resolveSelectedRun`, `:3061` `assertGroupMemberMayReadDescendant`                                                                  | `run: {workflowKey, runRef}` for a descendant, walked up through manifest `parentRun`; parallel-lane scope from the top link's `stepId`               | P2: path-prefix check          |
| `mcp-server.ts:1512` `readLiveChildRun`, `:1689-1705` liveChildRuns, `:1819-1834, 1890-1902` `childRun` in `workflow_status`, `:1546` `resolveSelfUsage` | Running children and settled `childRun` by key/ref                                                                                                    | P2                             |
| `McpToolDefinitions.ts:196`                                                                                                                              | `run` argument schema and description                                                                                                                 | P2: additive `child`           |
| MCP append/edit/remove/reorder (`:1972, 2235, 2362, 2397`) → `RunContinuationService`                                                                    | An agent in a child extends its own queue (dynamic extension)                                                                                         | **P2, blocking**: `RunAddress` |

### CLI

| Consumer                                                                              | What it does                                                    | Disp.                                |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------ |
| `CliJsonResultBuilder.ts:395-485` `buildSubWorkflowRuns`                              | `run --json` `subWorkflowRuns[]` `{workflowKey, runRef}`        | P2: emit the phase 3 tree shape now  |
| `HistoryInspectionCommands.ts` `history show`/`steps` (a child's own key works today) | Reads a child as a lineage                                      | P2: `--child <selector>` (read-only) |
| `HistoryInspectionCommands.ts:2117,2131` `historyListRowParent`                       | Nests `history list` by `parentLineage`                         | P3 (inert)                           |
| `cli.ts:2300-2330` `run --run <childRef>` (I7) and append                             | Direct child continue                                           | P2: refused (§2.3)                   |
| `CliRunSelector.ts:58,74`                                                             | Lineage and runRef resolution                                   | P2: plus `--child`                   |
| `CliStatusCommand.ts:83,167` → `GlobalWorkflowStatusService.ts:158-200`               | Child lineages listed as status rows; lock liveness by `runRef` | P2 lock helper; nesting P3           |

### Dashboard

| Consumer                                                                                                                                                                                                                                                                                                | What it does                                                                                   | Disp.                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `useSubWorkflowStepCard.ts:49-75` → `OpenChildRunButton.tsx:28` (`WorkflowStepItem.tsx:465`, `FinalStepFooter.tsx:271`)                                                                                                                                                                                 | **Open run →** navigates to `{childKey, RUN, childRef}`; name and state from `loadedWorkflows` | P2: navigate to a child address (§2.4)               |
| `SubWorkflowStepFields.tsx:438-446`, `InlineWorkflowSummaryCard.tsx:105`, `InlineProjectionBanners.tsx:41` (`readOnly.childRun`, `WebviewMessageTypes.ts:2971`) ← `InlineProjectionResolution.ts:149,166`, `InlineProjectionService.ts:1362,1398` (+ `WorkflowOrchestrator.ts:566` `readChildLineages`) | "Open the child run" links                                                                     | P2: link = child address; `readChildLineages` P2-del |
| `subWorkflowRuntimeMerge.ts:29` (`inboundMessageRouter.ts:1555, 1690-1708`), `outputProjection.ts:181`, `WorkflowStepsPanel.tsx:978`, `subWorkflowDisplay.ts:90,116,194`                                                                                                                                | Merges, displays and keys by child key/ref                                                     | P2: record / `child` entry                           |
| `ChildRunBreadcrumb.tsx:49` (`InlineBreadcrumbBar.tsx:22,38`), `useDisplayedChildRun.ts:20`                                                                                                                                                                                                             | Ancestry from `RunSummary.ancestorRuns`/`parentRun`                                            | P2: built from the address; deleted in P3            |
| `RunSummaryRow.tsx:123,251-266` **Started by**                                                                                                                                                                                                                                                          | `parentRun` link                                                                               | P2-del (the field is gone)                           |
| `useInlineTestRunControls.ts:215-282` `useChildRunTestSlot`, `inlineTestRunStore.ts:217,247`, `DashboardMessageRouter.ts:2610-2646`, `WorkflowOrchestrator.ts:4872-4998` (`RESOLVE_CHILD_RUN_TEST`, `fromChildRun`), `InlineTestRunLauncher.ts:227,272,335`                                             | Child-run Test slot; walks `parentRun` up to the root                                          | P2-del (the plan deletes it; its walk dies here)     |
| `RunViewPublisher.ts:467` (`SUB_WORKFLOW_RUN` notice via `parentLineage`)                                                                                                                                                                                                                               | Unavailable notice                                                                             | P2: by child address                                 |
| `RecentWorkflowCatalog.ts:241-272,414`, `RecentWorkflowTree.ts:51`, `WorkflowList.tsx:253,348,527`, `WorkflowSwitcher.tsx:392`, `copyWorkflowOptions.ts:13`, `useWorkflowContextMenu.tsx:163`, `subWorkflowDisplay.ts:29`, `WorkspaceSessionManager.ts:121`                                             | Child rows in the dropdown, bubbled state                                                      | P3 (inert). Attention: §2.2                          |

### Lock, watch and status

Covered in §4: `ExternalExecutionResolver.ts:311`, `ExternalRunWatchCoordinator.ts:373,467,567,589,1103`,
`WorkflowOrchestrator.ts:3003,4177`, `GlobalWorkflowStatusService.ts:190`, and the others listed there.

## 2. The run address

### 2.1 Type

```ts
// CtrlYokeTypes.ts — existing type gains a guard field
export interface WorkflowRunAddress {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** Never set: a child address is not assignable here. */
  readonly child?: undefined;
}
// SubWorkflowTypes.ts
export interface ChildRunAddress {
  readonly workflowKey: WorkflowKey; // root lineage
  readonly runRef: RunRef; // root run
  readonly child: readonly [ChildRunPathEntry, ...ChildRunPathEntry[]];
}
export type RunAddress = WorkflowRunAddress | ChildRunAddress;
```

- **The compiler finds every unconverted consumer.** `child?: undefined` on
  `WorkflowRunAddress` makes a `ChildRunAddress` unassignable to it, so a child address can
  never reach code that would read it as the root run. Converted APIs take `RunAddress`.
  Functions that take loose `(workflowKey, runRef)` parameters are not guarded. On a
  child-reachable path, move them to an address object.
- **Path helpers** in `WorkflowPaths`: `runAddressDir`, `runAddressFilePath`,
  `runAddressManifestPath`, `runAddressEventsPath`, `runAddressLiveUsagePath`, and
  `parseRunAddressFromWorkingFile` (tree-aware, containment-checked against `stateRoot`).
  Add `parentAddressOf(address)` and `parentLinkOf(address): SubWorkflowParentLink`. The last
  entry's segment maps to `{phase: QUEUE, stepId}` or `{phase: FINAL_STEP, loopIndex}`.
- **`SubWorkflowParentLink`** gains `child?: ChildRunPath`: the parent run's own child path.
  This lets a grandchild's in-memory parent link (`loadedParentRun`, `$parent:` resolution)
  name a parent that has no key of its own. It is in-memory only, because the path is the
  persisted link (§3).
- **Phase 3 conversion.** The INLINE view address `{base: RUN, inlinePath, levels}` converts
  to and from `ChildRunAddress` through `inlinePathToChildRunSelector` /
  `childRunSelectorToInlinePath` plus latest-attempt resolution.

### 2.2 A child instance's queue identity

A launcher-owned child instance's `QueueState` gets `childRun?: ChildRunAddress`, and its
`workflowKey`/`runRef` stay **undefined**. Every lineage-keyed structure then ignores
children without per-site checks. Those structures are: `lineageExecutionOwners` and
`findInstanceForLineage` (`WorkflowInstanceRegistry.ts:506, 715-740`), `lineageAddressOf`
(`:63`), `adoptInstanceLineageAddress`, `observeWorkflowActivity`, external watch,
`RunLifecycleService.findResidentInstanceForRun` and `isLineageExecuting`. If a child carried
the root's key instead, it would claim the root's lineage execution and steal its viewers.

Consequences to implement with the switch:

- `WorkflowInstance.getRunAddress(): RunAddress | undefined` is the single accessor. Audit
  the 45 `state.runRef` sites (10 files: `WorkflowInstance` 9, `WorkflowOrchestrator` 7,
  `PromptQueue` 6, `cli.ts` 5, `RunLifecycleService` 5, `SubWorkflowStepRunner` 4,
  `WorkflowInstanceRegistry` 4, `RunnerLockCoordinator` 2, `SubWorkflowLauncher` 2,
  `CommitMessageGenerator` 1). Every one that a child can reach goes through the accessor.
  The rest stay top-level by construction.
- `WorkflowInstanceRegistry.findInstanceForRunAddress(address)` matches launcher-owned
  instances by `childRun`. `bindClientToAddressedLineage` uses it for a child address so that
  a running child's terminal and live output still reach the client viewing it. An
  interactive child that waits on its TTY must stay reachable.
- Launcher-owned children emit no `WORKFLOW_ADDED` or dropdown summary. A lineage-less live
  instance would otherwise show as an unnamed row. In place of its row, the child folds its
  attention state into the root's summary: the root is `childRun.workflowKey`, and the state
  is waiting on a terminal, paused for usage or awaiting a decision. This pulls the plan's
  attention badge into round 3 in its simplest form, because the child rows that carried
  `bubbledChildState` disappear here.

### 2.3 Direct actions on a child in phase 2

**Recommendation (open question Q2):** refuse direct child actions with one typed
`ChildRunDirectActionError` ("continue the parent run") until phase 4 provides the child
mutation arm. That covers continue, append, edit and Re-run, from the dashboard, `ctrlyoke
run --run`, and CLI append. Two paths keep working:

- **D6**: the parent's continue re-enters its recorded child.
- **MCP mutations from the child's own execution**: the attached run, i.e. dynamic queue
  extension. `RunContinuationService.appendStepsToRun` and its siblings take a `RunAddress`.
  The child's run file is still self-contained in phase 2, and they take the **root**
  descriptor lock as their mutex.

A direct continue would otherwise need cross-process tree-lock acquisition for a child (§4),
which phase 4 needs anyway. Sub-workflows are unreleased, so a temporary refusal is not a
compatibility break.

### 2.4 The interim child view (rounds 3–4)

**Recommendation (Q3):** the RUN view address gains an internal `child?: ChildRunPath`,
read-only. `RunViewPublisher.readAddressedRunView` reads the child's definition and timeline
through `runAddress*` paths. Its run list is the root lineage's. The header offers no Run,
Re-run, Resume or edit actions for a child address, and every mutation path refuses it (the
§2.1 guard does this at compile time). **Open run →** and the "open the child run" links
navigate there. `ChildRunBreadcrumb` builds its crumbs from the address (the root run, then
one crumb per entry, labelled from the parent's step name) instead of `ancestorRuns`.
Phase 3 replaces all of this with the merged INLINE view and deletes `child` from the RUN
address.

## 3. Parent-step records

The directory is the attempt list. The step's runtime records only **which attempt its
current execution refers to**, which is all D6 needs. A second persisted list would go stale
when an attempt directory is deleted.

```ts
// SubWorkflowRuntimeMetadata (SubWorkflowTypes.ts:170)
childRun?: ChildRunRecord;                          // queue step, parallel member
childRunsByPass?: { [pass: string]: ChildRunRecord }; // finalStep slot only, 1-based pass
interface ChildRunRecord { attempt: number; resolvedWorkflowPath?: string }
// childWorkflowKey / childRunRef: no longer written; readers removed in step 6
```

- **Segment.** Level 1: the carried `stepId` (queue steps and parallel members; member ids
  are stable) or `final-<pass>`. Inside a child: the positional id
  `positionalStepIds(steps.length, parallelGroups)[index]` of the launching step in the
  child's definition, per the plan (I10). Step IDs survive replace (`PromptQueue.ts:3169`),
  rewind and `seedNewRun` (`WorkingFileManager.ts:1413`), so level-1 segments are stable.
- **Allocating an attempt.** The new attempt is `1 + max(numeric dirs in children/<seg>/)`.
  Publish it by renaming a staging dir (`children/<seg>/.staging-<token>/`, which
  `listChildRunDirs` already skips) onto `<attempt>`, and retry on
  `EEXIST`/`ENOTEMPTY`/`EPERM`. Allocation never reads the record, so a deleted or
  unrecorded attempt is never reused.
- **D6 (`resolveRecordedChildRun`).** Read `childRun` (or `childRunsByPass[pass]`).
  - The attempt dir is missing or unreadable, or the recorded file ≠ the current file, or
    there is no record: launch a new attempt.
  - The run file is `COMPLETED`: settle from it without a launch.
  - Otherwise: continue that attempt dir.

  The `parentRun` check disappears, because the path is the parent link. A finalStep pass
  now finds its own pass's attempt instead of whatever pass last overwrote the slot.

- **"Continue from step N".** The rewind clears `_runtime` and keeps `stepId`, so there is
  no record, and the next dispatch creates attempt n+1. Earlier attempts stay on disk as
  history. `seedNewRun` (Re-run, New Run (Don't Start)) gives a new run dir, so attempts
  restart at 1.
- **Settlement event.** `SubWorkflowOutput` gains `child?: ChildRunPathEntry`, relative to
  the run that records the event. Readers build the absolute address from the event's own
  run address. `hasSubWorkflowSettlement` and `subWorkflowChildKey` key on
  `segment#attempt`.
- **Additive.** These are `_runtime` fields (outside the definition hash) and an optional
  event field. Run file schema 4 and timeline schema 3 need no bump (§7).

## 4. Tree runner lock

**Record** (`WorkflowRunnerLock`, `CtrlYokeTypes.ts:2253`, schema stays 2):
`executingChildren?: ChildRunPath[]`. These are the child addresses executing under
`runRef`, relative to it. `updateHeartbeat` spreads the existing record
(`WorkflowLockManager.ts:216`), so heartbeats keep the field, and `isValidLock`
(`WorkflowLockInspector.ts:215`) ignores it.

**Sharing in-process.**

- `RunnerLockCoordinator` exposes `getTreeLease(): { workspaceRoot, workflowKey, runRef,
ownerToken }` while it holds a lock.
- The parent passes the lease through `SubWorkflowLaunchRequest` to
  `createLauncherOwnedInstance`.
- The child's coordinator runs in **member mode**:
  - `ensureRunnerLock` calls `WorkflowLockManager.registerExecutingChild(root, key,
ownerToken, path)` (under `withFileLock`, token-checked, spreading the record) and
    never calls `acquire`.
  - It starts no lock heartbeat. The root heartbeats, and it outlives the child because the
    parent awaits `done`.
  - It does no stop-request polling.
  - `ownsLock()` is true, so the claim paths skip.
  - `releaseRunnerLock` unregisters.
  - The child still heartbeats its own execution lease.
- Parallel members register concurrently, and the file mutex serializes them.
  `reserveLineage` stays for Test run launches only.
- **Root release** drops the whole file. Stop and teardown order is unchanged: the parent
  stops its children through `SubWorkflowControl.stop` before releasing.

**One coverage helper**, `lockCovers(lock, address: RunAddress)` in
`WorkflowLockInspector`: the key and `runRef` match, and either the address has no `child`
or `executingChildren` contains it. "The tree executes" stays `lock.runRef ===
address.runRef`. Sites:

| Site                                                                 | Change                                                                                                                                                                                               |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ExternalExecutionResolver.ts:311` `sameAddress`                     | `lockCovers`. The "active persisted state" fact reads the addressed (child) run file                                                                                                                 |
| `WorkflowOrchestrator.ts:4177` (in-flight check for an address)      | `lockCovers`                                                                                                                                                                                         |
| `WorkflowOrchestrator.ts:3003` (sibling VS Code stop)                | Unchanged; external sessions are per top-level run                                                                                                                                                   |
| `OutputHistoryManager.ts:1971` `getProtectedRunRefs`                 | Unchanged: protecting the root run dir protects the tree                                                                                                                                             |
| `RunBundleExporter.ts:669`                                           | Unchanged: any execution in the tree refuses export                                                                                                                                                  |
| `RunContinuationService.ts:306`                                      | Diagnostic only; `lockNamesTarget` uses `lockCovers`                                                                                                                                                 |
| `GlobalWorkflowStatusService.ts:190-197`                             | Unchanged in P2 (the root run is the one executing); P3 nests `executingChildren`                                                                                                                    |
| `ExternalRunWatchCoordinator.ts:373,467,487,567,589,1103`            | Unchanged: the glob `*/runner.json` and sessions stay per lineage. Watching child progress is P3 (summary rows read child runtime)                                                                   |
| `CliStatusCommand.ts:167`                                            | `lockCovers` once `status` takes `--child` (P3); unchanged in P2                                                                                                                                     |
| `WorkflowLockManager.ts:283-371` `normalizeStaleLocks`               | After reclaiming, mark each `executingChildren` run file and any other active child in that run's tree (one `listChildRunDirs` walk) `STOPPED`. `PAUSED` is kept. Report them in `recoveredRunFiles` |
| `WorkflowLockInspector.ts:251`, `WorkflowLockManager.ts:132,359,371` | Logging only                                                                                                                                                                                         |
| `ChildLineageReservation.ts:122,133,182,193,239`                     | Deleted with the child half (§6)                                                                                                                                                                     |

Startup recovery ("finalizes the exact interrupted `runRef`") also finalizes each
interrupted child manifest in that run's tree.

**Stop request** (`WorkflowStopRequest.ts`, no schema version): add an optional
`target?: ChildRunPath`.

- The root coordinator's `pollStopRequest` routes a targeted request to a new port
  callback, `stopChild(path)`. The instance finds its live child handle by the first entry
  and recurses into that child's instance for the rest. A request with no target stops the
  tree, as today.
- In-process, a child-view Stop skips the file. It goes through
  `findInstanceForRunAddress(address).stop()`.

**Cross-process direct child continue** (Q2, phase 4) means acquiring the root lock with
`runRef = root` and `executingChildren = [path]`. The root run file is not active, so the
resolver never mistakes the root for executing.

## 5. Scanners

| Scanner                                                                                                                           | Child runs                                                                                                                                                                                                                                                                                   | Result address   | Lands dormant? |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------------- |
| History search rebuild worker `historySearchRebuildWorker.ts:675` `listRunSources`                                                | Recurse each run with `listChildRunDirs`. Each child is its own `WorkflowRunSource` with `childPath`; the index stays keyed by manifest-path hash                                                                                                                                            | `RunAddress`     | yes            |
| `HistoryRunDocumentBuilder.ts:167-180`                                                                                            | Document `id` and fields gain the child selector. Without it a child's ids collide with its parent's (same key, ref and runId). Index `child` text instead of key/ref (`:119-127`). **Bump `INDEX_SCHEMA_VERSION` 2→3** (`HistorySearchIndexLayout.ts:24`; a per-version, rebuildable cache) | `RunAddress`     | yes            |
| `HistorySearchIndexService.ts` (results; the test-lineage filter at `:925-938`)                                                   | Results carry `childPath`. The test filter applies to the root key, which covers a test run's children                                                                                                                                                                                       | `RunAddress`     | yes            |
| `HistorySearchService.searchLegacy` (`:194`, `:365`)                                                                              | Same recursion                                                                                                                                                                                                                                                                               | `RunAddress`     | yes            |
| `HistoryRunDeepScanner.ts:36,47`                                                                                                  | `parseRunTreeArtifactPath` instead of `parseRunArtifactPath`; events path from the same dir                                                                                                                                                                                                  | `RunAddress`     | yes            |
| `WorkspaceStatsService.ts:170,227`                                                                                                | Run stats fold the tree into the root run. Workflow count = lineage dirs (children no longer count)                                                                                                                                                                                          | root run         | yes            |
| `LifetimeUsageStore.ts:679,993`                                                                                                   | A run's contribution sums its tree. The change stamp must cover the tree. The root's `events.jsonl` gets `SUB_WORKFLOW_SETTLED` on every child settle, so the root stamp moves; use the max over child manifests too, so mid-run usage is not missed. Same record shape (§7)                 | root run         | yes            |
| `ProjectStateInspection.ts:30,87`                                                                                                 | No change (the lock stays per lineage; the latest run timestamp is top-level)                                                                                                                                                                                                                | —                | —              |
| `OutputHistoryManager` retention `pruneOldRuns` (`:1778`), `getRunsForWorkflow` (`:1352`)                                         | Counts top-level runs only. Deleting a run removes its tree. New guard: a deletion candidate with a live or paused descendant (`findActiveDescendant(runDir)`: one `listChildRunDirs` walk plus a run-file state read, candidates only) is kept. Replaces `isNeededByResumableParent`        | top-level        | guard yes      |
| `HistoryTrashRepository` (`directorySize` `:179` already recursive; `moveRunDir` `:312` moves the tree; `restore` `:978`)         | Same `findActiveDescendant` guard for run, lineage and clear-all trash. Restore brings the tree back. At trash expiry `removeRunDefinitionAnchors` (`:1144`) must also remove `<anchors>/<key>/<runRef>/` (§0)                                                                               | top-level item   | guard yes      |
| `RunDefinitionAnchor.anchorUnrecordedHistory` (`:586`)                                                                            | Recurse into `children/` (children predating the baseline: dev data only, but cheap). `definitionAnchorLayout` becomes tree-aware                                                                                                                                                            | anchor per child | yes (step 1)   |
| `WorkingFileMetadata.ts:61` (lineage recency)                                                                                     | No change: the parent run file is written at each child launch and settle. A long child does not move recency until then, which is acceptable because live runs sort as executing                                                                                                            | lineage          | —              |
| `AddressedPriorContextResolver` (`:322` `resolveSource`, `:372` `readRuns`, `:184` `resolveParent`, `:403` `assertAuthorizedRun`) | `priorContext: {workflow, run}` still names top-level runs only (a child has no key, so nothing to name). `$parent:` for a relocated child: parent = `parentAddressOf(own address)`, read through `runAddress*`. `assertAuthorizedRun` accepts a child dir under a real run                  | `RunAddress`     | no (switch)    |
| `WorkflowLineageRepository.isReferencedAsPriorContext` (`:1259`)                                                                  | Also scan child run files (`listChildRunDirs`) for `priorContext` naming the run being deleted                                                                                                                                                                                               | —                | yes            |
| External watch glob `*/runner.json` (`ExternalRunWatchCoordinator.ts:373`)                                                        | No change                                                                                                                                                                                                                                                                                    | lineage          | —              |
| `RunBundleExporter.ts:430` / `RunBundleImporter.ts:125`                                                                           | Export copies every child's manifest, events (through the same redaction transform), run file and anchored launch context under `children/…`. Import recreates the tree under the new run dir and anchors each child (`publishAnchoredRun` with a child path). No `parentRun` rewriting      | bundle-relative  | no (step 6)    |

## 6. Deletions

All of this goes in step 6 unless noted. Test lineages keep `resolveIndexedLineage`,
`collectChildLineages`, `collectChildLineagesLocked`, `moveLineageTree`,
`isIndexedHiddenLineage`, `reserveLineage`, `ChildLineageLaunch` (the `testRun` branch) and
`createChildLineageDraftTarget`'s Test path.

- `WorkflowLineageRepository.ts`: `HIDDEN_LINEAGE_INDEXES.CHILD` (`:139`),
  `resolveChildLineage` (`:770`), `isIndexedChildLineage` (`:980`).
- `WorkflowLineageDescriptor.childLineages`/`parentLineage` (`CtrlYokeTypes.ts:912,914`).
  The types go; descriptor writers already spread unknown keys, so dev descriptors stay
  readable.
- `ChildLineageReservation.ts`: `claimChildRunForContinuation`, `assertChildRunContinuable`,
  and the `parentRun` branch of `WorkflowInstance.childLineageOptions` (`:2125`).
  `reserveChildLineage`, `ChildLineageBusyError` and `ChildLineageDeletedError` serve Test
  runs: rename to `HiddenLineageReservation.ts` / `reserveTestLineage`.
- `WorkflowInstance.ts:3157` claim branch, and the direct child restore
  (`restoreDirectChildExecution`, `:3127` `directChild`), replaced by the §2.3 refusal.
  `RunLifecycleService.ts:879`.
- `WorkingFileManager.ts:1338` (`subWorkflowRerunRefusal`) and `:1356`; the `parentRun`
  parameters of `promoteToNewRun` (`WorkingFileManager.ts:1147`, `PromptQueue.ts:2689`),
  `TimelineRecorder.initializeRunAt` (`:65`), `RunMaterializer` and `RunBundleImporter`
  (top-level runs never had one).
- `OutputHistoryManager.ts`: `resolveAncestorRuns` (`:1538`), the ancestry enrichment
  (`:1508-1528`), `RunSummary.parentRun` (`:1617`), the retention child exception
  (`:1807-1821`), `isNeededByResumableParent` (`:1853`), `recordsChildRun` (`:2387`).
  `RunSummaryCache.resolveParentRun` (`:115`). `RunSummary.parentRun/ancestorRuns/
parentRunName`, `RunAncestor` and the depth constant (`WorkflowTimelineTypes.ts:148-179`).
  `OutputHistoryTypes.ts:131,158`.
- `HistoryTrashRepository.ts`: `assertNotIndexedChildLineage` (`:580`),
  `ChildLineageDeleteError` (`:102`), and the child half of `collectTrashableDescendants`
  (`:559`). `HistoryTrashTypes.parentWorkflowKey` stays readable, and Test lineages still
  write it.
- `WorkflowRunSelector.ts:51` (the `parentLineage` clause only). `RunLaunchContextReader.ts:130`
  `isTestLineage` (the `parentLineage` walk; isolation = the root key's `testRunOf`).
- `InlineProjectionService` `readChildLineages` fallback (`:1398`) and its wiring
  (`WorkflowOrchestrator.ts:566`).
- The child-run Test slot: `RESOLVE_CHILD_RUN_TEST` (`WorkflowOrchestrator.ts:4899`,
  `DashboardMessageRouter.ts:2610-2646`), `fromChildRun`,
  `InlineTestRunLauncher.resolveChildRunTarget`/`assertChildRunTarget` (`:227,272,335`),
  `useChildRunTestSlot` (`useInlineTestRunControls.ts:215-282`) and its store keys. These
  were planned for phase 3. They go here because their `parentRun` walk has nothing left to
  walk.
- `RunSummaryRow` **Started by** (`:123,251-266`), because its field is gone.
  `useDisplayedChildRun` switches to the address.
- The legacy branch of `childRunAddressOf` (step 4) and every `childWorkflowKey`/`childRunRef`
  reader.
- **Tests:**
  - Delete `ChildLineageLifecycle.test.ts`.
  - Remove the child cases from `WorkflowLineageRepository.test.ts`,
    `OutputHistoryManager.test.ts` (ancestry, retention), `RunLifecycleService.test.ts`
    (direct child continue), `WorkspaceSessionManager.test.ts`,
    `InlineTestRunLauncher.test.ts` (`fromChildRun`) and `ChildRunNavigation.test.tsx`.
  - `RecentWorkflowCatalog.test.ts` and `RecentWorkflowTree.test.ts` child cases go with
    their code in P3.
  - `TestRunLineageLifecycle.test.ts` stays green, as the guard on the shared machinery.

## 7. Persisted-format impact

| Store                                                              | Change                                                                                                                                                                                                                               | Bump?                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Run file (4)                                                       | `_runtime.childRun`, `childRunsByPass` added; `childWorkflowKey/childRunRef` no longer written (unreleased). Child run files: same format, new location                                                                              | no                                                                                             |
| Timeline (3)                                                       | `SUB_WORKFLOW_SETTLED.child` added. A child manifest writes `workflowId` = root key, `runId` = root runId, and no `parentRun`                                                                                                        | no                                                                                             |
| Lineage descriptor (1)                                             | `childLineages`/`parentLineage` no longer written                                                                                                                                                                                    | no                                                                                             |
| Runner lock (2)                                                    | `executingChildren` added. An older ctrlyoke reads the lock as "root run executing", which is true, and cannot run a tree itself. Its stale reclaim would leave children active on disk; a newer host's startup recovery sweeps them | no                                                                                             |
| Stop request (unversioned)                                         | `target` added                                                                                                                                                                                                                       | no                                                                                             |
| Definition anchors (format 1)                                      | New files under `<key>/<runRef>/children/`                                                                                                                                                                                           | no                                                                                             |
| Managed worktree record (1)                                        | A D4b child's record gains `childPath`; lookup (`WorktreeManager.ts:2001`) matches it exactly. Branch `ctrlyoke/<name>/<rootRunRef>-c<hash12(child selector)>` (it must satisfy the `runRef` pattern in `WorktreeUtils.ts:303`)      | no. An older build cannot run a parent with workflow steps, so it never resolves these records |
| Execution leases / coordination board (1)                          | Child identity for display only: additive `childPath`                                                                                                                                                                                | no                                                                                             |
| Search index                                                       | Child documents and new ids                                                                                                                                                                                                          | **`INDEX_SCHEMA_VERSION` 2→3** (rebuildable cache, per-version directory)                      |
| Lifetime usage (1)                                                 | Child usage attributed to the root run; same shape                                                                                                                                                                                   | no                                                                                             |
| Run bundle (2)                                                     | `children/` entries added; older importers ignore them                                                                                                                                                                               | no                                                                                             |
| Trash index                                                        | `parentWorkflowKey` stays readable                                                                                                                                                                                                   | no                                                                                             |
| CLI `run --json` `subWorkflowRuns`, MCP `workflow_status.childRun` | Unreleased fields, reshaped                                                                                                                                                                                                          | no envelope bump                                                                               |
| MCP `run` argument                                                 | `child` (selector string) added                                                                                                                                                                                                      | additive                                                                                       |

No migration of existing child lineages. They stay as ordinary hidden-looking lineages until
deleted. Once the CHILD index is gone, the catalog shows them as top-level rows; see Q6.

## 8. Step breakdown

Each step is one session and leaves `npm test` green.

**Round 2: dormant foundations**

1. **Run addresses and tree-aware anchors.** `RunAddress` / `WorkflowRunAddress.child?:
undefined` / `ChildRunAddress.child`; the `runAddress*` path helpers,
   `parseRunAddressFromWorkingFile`, `parentAddressOf`, `parentLinkOf`; the `listChildRunDirs`
   `ENOENT` fix. Make `definitionAnchorLayout` delegate to `childDefinitionAnchorLayout` for
   nested paths. `removeRunDefinitionAnchors` removes the run's anchor subtree.
   `anchorUnrecordedHistory` recurses.
   - Files: `SubWorkflowTypes.ts`, `CtrlYokeTypes.ts`, `WorkflowPaths.ts`,
     `RunDefinitionAnchor.ts`, `test/helpers/trustedRunFile.ts` (child paths).
   - Tests: `WorkflowPaths.test.ts`, `ChildRunAddress.test.ts`, a RunDefinitionAnchor test
     showing that a tampered nested child run file in workspace mode is untrusted.
   - Invariant: the three-level parsers are unchanged; nothing writes under `children/`.
2. **Tree runner lock.** `executingChildren`; `registerExecutingChild`/
   `unregisterExecutingChild`; `RunnerLockCoordinator` `getTreeLease` and member mode;
   `lockCovers` and the §4 site changes; `normalizeStaleLocks` and startup recovery sweep
   children; stop-request `target` and the `stopChild` port.
   - Files: `CtrlYokeTypes.ts`, `WorkflowLockManager.ts`, `WorkflowLockInspector.ts`,
     `WorkflowStopRequest.ts`, `RunnerLockCoordinator.ts`, `ExternalExecutionResolver.ts`,
     `WorkflowOrchestrator.ts` (in-flight check), `RunContinuationService.ts`.
   - Tests: lock manager tests (heartbeat keeps the list, token-mismatch refusal, concurrent
     registration, a lock without the field), coordinator member-mode tests, stale reclaim
     over a synthetic tree, stop routing.
   - Invariant: no production caller enters member mode yet.
3. **Scanners and guards.** Recursion and `RunAddress` results for the history search worker,
   document builder (index 3), service, legacy search and deep scanner;
   `WorkspaceStatsService` / `LifetimeUsageStore` tree folding; `findActiveDescendant` in
   retention and trash; the `isReferencedAsPriorContext` child scan.
   - Tests on synthetic trees written with `trustedRunFile`.
   - Invariant: results for trees without `children/` are byte-identical.

**Round 3: switch-over**

4. **Consumer plumbing, still on old storage.** Add `childRunAddressOf(stepRuntime,
parentAddress, pass?) → RunAddress | undefined`. For now it reads the legacy
   `childWorkflowKey/childRunRef`, which are a valid top-level `RunAddress`, as well as the new
   record. Settlement readers accept `child`. Convert to `RunAddress`:
   - prior context: `RunOutputResolver`, `HarnessIntegration`, `child=` in the metadata
     block and the `read_output` hint; update `src/templates/skills/ctrlyoke-syntax/SKILL.md`
     and `docs/workflows/sub-workflow-steps.md`;
   - MCP: `requireRunAddress`/`resolveRun` tree-aware, `run.child`, the path-prefix
     descendant and lane check, liveChildRuns;
   - `RunContinuationService` (attached-run mutations);
   - CLI: `history show/steps --child` and the `subWorkflowRuns` tree;
   - `WorkflowInstance.getRunAddress`, `WorkflowInstanceRegistry.findInstanceForRunAddress`;
   - the RUN view address `child` (§2.4), `RunViewPublisher`, **Open run →** and the
     inline links, `ChildRunBreadcrumb` from the address;
   - the dashboard merge and display helpers.

   Tests: existing sub-workflow suites still pass on old storage, plus new MCP and CLI cases
   with synthetic nested trees.

5. **Relocation.**
   - Children are published under the parent run: a staging dir, then the attempt rename;
     anchored; `initializeRunAt` with the root key and runId, and no `parentRun`.
   - The §3 records, with D6 by record and path.
   - The tree lease passed through `SubWorkflowLaunchRequest`, and member mode switched on.
   - `QueueState.childRun`, with key and ref undefined; history path from the address.
   - Launcher-owned children hidden from summaries, with attention folded into the root.
   - Direct child actions refused (§2.3).
   - The D4b managed worktree identity and branch (§7).
   - `AddressedPriorContextResolver` parent from the path; `RunLaunchContextReader` by
     address.
   - Files: `SubWorkflowStepRunner.ts`, `SubWorkflowLauncher.ts`, `SubWorkflowTypes.ts`,
     `WorkflowInstance.ts`, `WorkflowInstanceRegistry.ts`, `WorkingFileManager.ts`,
     `PromptQueue.ts`, `WorktreeManager.ts`, `RunLaunchContextReader.ts`,
     `AddressedPriorContextResolver.ts`, `cli.ts`, `RunLifecycleService.ts`.
   - Tests: rewrite `subWorkflowHost.integration.test.ts` and
     `cli-subworkflow.integration.test.ts` around paths and attempts. Add a finalStep pass
     N+1 that does not overwrite pass N's record, D6 reattach after a stop, a rewind that
     creates attempt 2, parallel members registering on one lock, and a stale tree lock
     sweep.
   - Invariants:
     - No new `.runs/<key>` dir is created by a child launch.
     - The root lock names the root run for the whole tree's execution.
     - A child instance never appears in `lineageExecutionOwners`.
6. **Deletions and bundles.** Everything in §6, plus export and import of `children/` (§5).
   - Tests: bundle round-trip with a two-level tree; trash and restore of a run with
     children; refusal while a descendant is paused; pruning keeps a run with a paused
     descendant.
   - Invariant: `grep childWorkflowKey|childRunRef|parentLineage|childLineages|ancestorRuns`
     finds only P3-scheduled dashboard and CLI-list code and test-lineage code.

## 9. Risks and open questions

**Questions for Nathan**

- **Q1: a child queue's identity.** The recommendation is `workflowKey/runRef` undefined plus
  `childRun` (§2.2). The alternative, root key and ref plus `child`, needs an "is this a
  child" check at every lineage-keyed registry site and fails open (a child claims the root
  lineage).
- **Q2: direct child actions in phase 2.** The recommendation is to refuse until phase 4. The
  alternative implements cross-process tree-lock acquisition and child-addressed
  continue/append now, for code phase 4 then rewrites.
- **Q3: the interim child view.** The recommendation is a read-only RUN address with `child`,
  removed in phase 3. The alternative hides **Open run →** between rounds 3 and 4.
- **Q4: managed worktree branch name for a D4b child.** The proposal is
  `ctrlyoke/<childName>/<rootRunRef>-c<hash12>`. It is unique per attempt but not readable.
  Is something like `…/<rootRunRef>/<stepLabel>-<attempt>` preferred?
- **Q5: lifetime usage and workspace stats.** Fold children into the root run and lineage
  (proposed), or keep a per-child breakdown?
- **Q6: existing dev child lineages.** Once the CHILD index is deleted they show as top-level
  dropdown rows. Is that acceptable as dev data, or should round 3 hide any lineage that
  still has `parentLineage`? That would take one line in `RecentWorkflowCatalog`, removed
  in phase 6.

**Risks**

- **Windows path length.** Each level adds about 49 characters
  (`children/<uuid>/<n>/`), and the anchors mirror it under the user state home. Three
  levels under a user-mode `C:\Users\…\.ctrlyoke\projects\<slug>-<hash>\.runs\<key>\<runRef>\`
  passes 260. Before step 5, check on Windows that Node `fs`, `writeFileAtomic`, the
  `withFileLock` lock files and VS Code's file watchers work past `MAX_PATH`. If they don't,
  shorten level-1 segments, for example to a 12-hex prefix of the `stepId` (still unique per
  run, which `formatChildRunSegment` would check).
- **Positional segments below level 1** (the plan's I10 choice) are positions. A child
  rewound to before a launched grandchild, with a step then inserted before it, makes the
  same segment name a different step. Attempts never collide (allocation is `max + 1`), but
  phase 3's "runs of this step" list would mix them. Phase 4 must keep this in mind when the
  child's definition moves into the parent.
- **Step 5 is the largest step.** If it runs over, split it there: storage plus D6 plus the
  queue identity first (the tree lock comes later in that same step), then the managed
  worktree and prior-context parent pieces. Step 4 already made every reader
  address-agnostic, so either half leaves `npm test` green.
- **Live child output for an external process.** With no child lineage there is no child
  `runner.json` for `ExternalRunWatchCoordinator` to discover. A client viewing a child that
  another process is executing sees a snapshot until phase 3's summary rows (which read child
  runtime) land.
- **Status listings** (`ctrlyoke status`, MCP `workflow_status` without `run`, the global
  status service) stop listing running children as rows until phase 3 nests them. They still
  report the parent as running.
