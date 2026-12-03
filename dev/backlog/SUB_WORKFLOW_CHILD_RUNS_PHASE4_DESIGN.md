# Sub-workflow child runs: phase 4 design (one definition)

**Status:** design note for phase 4 (rounds 15–18) of
`dev/backlog/SUB_WORKFLOW_CHILD_RUNS_REDESIGN_PLAN.md` (the spec), amended by step 14a to apply the
Decision "Phase 4 design note review (round 14)". It covers "The model" item 1, "Execution: the
joined view", the remaining "Phase 4 spike" scope, the "+N follow-ups" note and the child
follow-ups the merged view (phase 3 note §2.4) left disabled. Phase 4 converts **inline** children
only; file children keep the phase 2 layout until phase 5 (§3.2). Symbols were checked against
`b4699170e`. **Decision** marks a choice the spec leaves open; **Contradiction** marks something in
the spec that the code makes wrong or unimplementable as written.

## 0. Summary

- **Stable inline ids.** Each inline step's id and each inline `parallel` group's id is persisted
  in the run file's inline bodies (`_runtime: { stepId }`, `_runtime: { groupId }`), run-file only,
  anchored with the definition, and stripped by every authored exit (§2). Runtime keys,
  `activeParallelGroup`, open inline view addresses and grandchild segment names then survive
  appends, promotions and reorders.
- A **joined child** (an inline child whose ancestors are all inline) stores only execution
  state: `children/<seg>/<n>/run.json` (root runtime, runtime per stable step id, a child-local
  timeline revision) plus its `manifest.json`/`events.jsonl`/`live-usage.json` (§3). Until the
  flip in round 17 it also keeps a derived `workflow.ctrlyoke.json`, regenerated from the join on
  every child write, so every unconverted reader keeps working and `npm test` stays green.
- **File children**, and every child below one, keep the self-contained phase 2 layout until
  phase 5. Their reader is live code, not legacy (§3.2).
- Every joined child's definition lives in the **root** run file: level 1 is the root wrapper's
  `workflow`, level _k_ a wrapper nested inside it (§4.2). So the spec's "parent run file" is
  always the root run file in phase 4.
- A joined child's definition is rebuilt on load by one pure, versioned function,
  `buildChildDefinition`, from the wrapper and a **launch record** in the child manifest's
  `launchContext.definitionInputs` (§3.3, §4). The launch calls the same function. Recorded
  settings defaults overwrite their keys. A wrapper body hash recorded at launch says whether the
  body is unchanged since launch; a built-hash mismatch is then a logged warning.
- Rebuilding for execution or mutation requires the child's anchor to carry `launchContextHash`
  (§3.4).
- One read seam, `ChildRunStore.readJoined(address)`, returns a `WorkingFile`-shaped joined view
  (§5). One write seam, `ChildDefinitionTransaction`, takes the root descriptor lock, the root
  run-file lock and then the child's `run.json` lock, runs the existing top-level transforms on
  the joined child and commits a wrapper replacement into the root run file (§6). CLI, MCP,
  dashboard and undo all use it.
- A direct child continue runs under a **`RunTreeLockHost`** (a core module the CLI also uses),
  which holds the root lock with `executingChildren`. It is refused while the root executes (Q6
  reversed). `isRunInFlight`, undo's in-flight refusal and status count a lock's
  `executingChildren` (§7).
- CLI: `append --child` (append always continues), `continue --child`, and
  `step edit/remove/reorder --child` (§8.1).
- The spec's fallback (keep the child's own definition copy plus write-back) stays available until
  round 16's gate (§10).

## 1. Where phase 4 starts

### 1.1 What a child's run file holds today, and who writes it

A launched child gets a self-contained `workflow.ctrlyoke.json`. It is built and written in this
order:

1. **Materialize** (`SubWorkflowStepRunner.prepareSubWorkflowLaunch`,
   `src/core/SubWorkflowStepRunner.ts:760`). For an inline wrapper this calls
   `materializeInlineSubWorkflow` (`src/utils/InlineSubWorkflowMaterializer.ts:127`) with three
   inputs: the parent queue's `getWorkflowFile()` (`PromptQueue.ts:1436`), the run-start vars
   (`getRunStartView(context).vars`) and the wrapper step. It normalizes the inline definition
   (`normalizeInlineWorkflowDefinition`), runs `layerInlineRoot` (`:166`: inherited execution
   keys, `priorContext` in its run form, `maxSteps`, the parent's `trustedExternalRoots`, and
   `vars` = parent ⊕ inline ⊕ host) and sets `name` to the display name. A Test-run tree applies
   `isolateDescendantWorktree`. A **file** wrapper (`workflow: <path>`) is parsed from the file
   instead and keeps "file rules" (no inheritance); D6 compares the recorded
   `childRun.resolvedWorkflowPath`.
2. **Load** (`WorkflowInstance.loadFromMemoryOrThrow`, `src/core/WorkflowInstance.ts:2337`). The
   host's `prepareParsedWorkflow` runs here. For the CLI that is `mergeCliVarsIntoWorkflow`
   (`src/cli/CliWorkflowInstanceFactory.ts:109`), which re-applies `--var` over the inline
   defaults. Then `withPositionalStepIds` (`src/core/StepIdentity.ts:180`) gives the steps `p1`,
   `p3.2`, and `isolateTestDescendant` (`:1980`) runs.
3. **Draft** (`PromptFileLoader.loadParsedPromptFile`). `createChildRunDraft`
   (`WorkingFileManager.ts:1051`) writes the steps under `children/<seg>/.staging-<token>/`.
   `updateWorkingFileProperties(extractWorkflowProperties(…))` then copies the root properties
   and records `_runtime.cliVarNames` (`PromptFileLoader.ts:286`), and `populateSettingsDefaults`
   (`:675`) backfills harness, model, execution mode, agent, skills, `resumeSession`,
   `mcpServers`, `hooks`, both conditions, `priorContext`, `errorBehavior`, `additionalArgs` and
   `toolPermissions`, recording them in `_runtime.settingsDefaultedKeys` (`:309–311`).
4. **Publish** (`WorkingFileManager.promoteChildRun`, `:1357`). `buildPromotedRunFile`, then
   `TimelineRecorder.initializeRunAt` (`TimelineRecorder.ts:54`: the manifest's
   `initialDefinition` snapshot and `launchContext`). The attempt is allocated under the segment
   lock by reading the **parent's** run file raw (`:1438`) and its timeline, and the staging dir
   is renamed onto `<attempt>` through `writeAnchoredRunDefinition` with `launchContextHash`.
5. **Runtime.** `WorkingFileManager.writeQueueState` (`:3376`) reads the file, merges disk steps,
   and writes the whole file back on every runtime flush. Other writers: `updateWorktreeRuntime`
   (`:3651`), `updateWorktreeNotice` (`:3690`), `updateWorkingFileProperties` (`:3725`),
   `restoreRejectedDefinition` (`:886`), `OutputHistoryManager.repairWorkingFileTokenTotals`
   (`:2174`), `WorkflowLockManager.stopInterruptedRunFile` (`:77`, raw `writeFileAtomic`, no
   anchor), `RunBundleChildImporter.importChild` (`:79`), and `RunContinuationService`'s private
   anchored writer (`writeWorkingFileAtomic`, `:1816`) for a child's own-execution MCP mutations.

So the definition is duplicated: once in the root wrapper, once in the child copy. The copies
can diverge today in one way: MCP mutations from the child's own execution (`ownExecutionOf`,
`src/core/orchestration/ChildRunDirectAction.ts:49`) edit the child copy only.

### 1.2 Finding: the launch and the projection inherit from different parent roots

`materializeInlineSubWorkflow` is handed `promptQueue.getWorkflowFile()`. After a fresh load that
object includes the parent's settings-backfilled keys: `PromptFileLoader` does
`Object.assign(promptFile, defaults)` before `loadPrompts`. After a restore it is the parent's
working file, whose root holds them too. `layerInlineRoot` copies every inheritable key that is
defined, so a launched child inherits the parent's settings-backfilled `harness`, `model`,
`hooks`, `toolPermissions` and so on as if the parent's author had written them.

The projection, the inherited-values panel and Test run instead start from `authoredWorkingRoot`
(`src/core/InlineInheritedLayer.ts:32`, used by `materializeInlineChain`,
`src/core/InlineChainMaterializer.ts`). That function strips `_runtime.settingsDefaultedKeys`.
`withInlineChildSettingsDefaults` (`src/core/InlineChildSettingsDefaults.ts:18`) documents that
behaviour as the intended one ("the child still does not inherit the parent's
settings-backfilled keys").

The values usually agree, because they come from the same settings. They differ when settings
changed between the parent's load and the child's launch (for example a resumed parent), and the
provenance always differs. Phase 4 records whichever one the launch uses (§3.3). **Decision
(Q11, proceeding as recommended, awaiting Nathan's confirmation):** switch the launch to
`authoredWorkingRoot`, as its own step (18d), so preview, projection, Test run and launch layer
the same root and the child's settings defaults come from its own launch record. Until then the
launch record captures the backfilled root the launch uses today, so the spike is
behaviour-neutral.

### 1.3 Readers of a child's definition (inventory)

A **P4** row switches to `ChildRunStore` (§5); the "Needs" column notes what it reads. **Runtime**
means the row reads only `_runtime`, so a `run.json` read is enough. **Parent** means the row
reads a parent run file that can itself be a child. Until the flip (step 17b) every row keeps
working unchanged against the derived legacy copy (§5.3); the conversion happens in the step the
row is assigned to in §11.

#### Engine

| Consumer                                                                                                                         | Reads                                                      | Needs                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `WorkingFileManager.readVerifiedWorkingFile`/`readWorkingFile` (`:838`)                                                          | whole file, anchor-verified, `restoreTrustedRunDefinition` | P4: child queue reads the join; verification moves to the root file and the launch record             |
| `WorkingFileManager.writeQueueState` (`:3376`), `resyncQueueFromDisk`                                                            | read-merge-write of the whole file                         | P4: child mode reads the join and writes `run.json` (§5.3)                                            |
| `updateWorktreeRuntime`/`updateWorktreeNotice` (`:3651`/`:3690`)                                                                 | `_runtime`                                                 | P4 runtime: `run.json`                                                                                |
| `updateWorkingFileProperties` (`:3725`)                                                                                          | root properties + `_runtime`                               | P4: a child's properties are written once, at launch, into the launch record; afterwards refused (Q3) |
| `promoteChildRun` (`:1357`, parent read `:1438`)                                                                                 | **parent** `_runtime.childRun`/`childRunsByPass`           | P4 parent: a child parent's records come from its `run.json` (`stepRuntime`)                          |
| `readCurrentDefinitionHead` (`:1180`)                                                                                            | staged draft                                               | P4: there is no child draft file; the launch builds in memory (§4.3)                                  |
| `PromptQueue.restoreFromWorkingFile` (`PromptQueue.ts:485`)                                                                      | whole file                                                 | P4: via the join (it already takes the address from `parseRunAddressFromWorkingFile`)                 |
| `PromptQueue.mergeDiskStepsWhileLocked`/`reconcileAndCloseParallelGroup`/`mergeStepsFromDisk` (`:1235`/`:1291`/`:2209`)          | definition, revision, `activeParallelGroup`                | P4: via the join                                                                                      |
| `PromptQueue.claimStepById` → `RunContinuationService.claimStepAtRun` (`:1828` → RCS `:891`)                                     | definition + runtime                                       | P4: claim on the join, write `run.json` (claim is runtime-only)                                       |
| `WorkflowInstance.executeContinuationAtAddress` → `loadWorkingFile` → `restoreWorkflowFromWorkingFile` (`:3216`/`:2497`/`:2449`) | whole file                                                 | P4: via the join                                                                                      |
| `WorkflowInstance.setupPromptFileWatcher` (`:7430`)                                                                              | steps of the watched file                                  | P4: watch the root run file **and** `run.json`; read the join (§5.4)                                  |
| `WorkflowInstance.initializeNewWorkflow` (`:7905`)                                                                               | staged draft                                               | P4: replaced by the in-memory build                                                                   |
| `WorkflowInstance.getDefinitionRevisionContext` (`:7557`)                                                                        | the queue's `definitionRevision`                           | P4: the child-local timeline revision (§5.5)                                                          |
| `SubWorkflowStepRunner.resolveRecordedChildRun` (`:1125`)                                                                        | `_runtime.executionState`                                  | P4 runtime                                                                                            |
| `WorkingFileManager.readWorkingFileFromDisk` (`:344`) via `normalizeParsedWorkingFile`                                           | whole file, `assertWritableSchema(WORKFLOW_DEFINITION)`    | callers converted; never handed a `run.json`                                                          |
| `RunDefinitionAnchor.verifyRunDefinitionFile` (`:677`), `anchorUnrecordedHistory` child walk (`:593`)                            | child definition hash                                      | P4: a joined child has no definition to anchor; the walk anchors self-contained child files only      |
| `RunDefinitionAnchor.verifyLaunchContextAnchor` (`:313`)                                                                         | anchor `launchContextHash`                                 | P4: a strict mode that requires the hash guards the launch record (§3.4)                              |
| `WorkflowLockManager.stopInterruptedRunFile` (`:77`, walk `:435`)                                                                | `_runtime`, step `_runtime`                                | P4 runtime: settle `run.json`                                                                         |

#### Orchestration

| Consumer                                                                                                                                                                                            | Reads                                                                                                             | Needs                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RunContinuationService.readRun` (`:1415`) and every static on a child address (`appendStepsToRun` `:416`, `appendStepsToActiveParallelGroup` `:624`, `claimStepAtRun` `:891`, edit/remove/reorder) | definition, revision, `_runtime`                                                                                  | P4: child arm through `ChildDefinitionTransaction` (§6)                                                                                                                   |
| `PromptFileLoader.reloadFromWorkingFile` (`:378`)                                                                                                                                                   | definition, root properties, `importedFrom`; validates steps (`:441`)                                             | P4: via the join; validates in run-file mode (§2.2)                                                                                                                       |
| `SubWorkflowLauncher.readCompletedChild` → `withRecordedRun` (`:167` → `:709`), `withRecordedChildRun` (`:691`)                                                                                     | `_runtime.worktree`, step `_runtime` harness/model                                                                | P4 runtime                                                                                                                                                                |
| `SubWorkflowLauncher.startChild` resume branch (`:226`)                                                                                                                                             | manifest revision, then `executeContinuationAtAddress`                                                            | P4: compares the **root** revision (§7.1)                                                                                                                                 |
| `ChildRunRowReader.readAttempt` (`:285`), `read` (`:147`, parent)                                                                                                                                   | name, step count, `[currentIndex].name`, terminal statuses; file mtime stamp                                      | P4: via the join; stamp = root file stamp + `run.json` stamp; "+N follow-ups" (§8.5)                                                                                      |
| `RunViewPublisher.publishChildRows` (`:356`), `readAddressedRunView` (`:1003`), `readHistoryCacheStamp` (`:1085`)                                                                                   | whole file sent to the webview; integrity via `inspectDefinitionIntegrity`                                        | P4: via the join; integrity is the root's (§5.6)                                                                                                                          |
| `OutputHistoryManager.loadHistory` (`:1301`), `getRunSummaryAtAddress` → `readRunFileSummaryFields` (`:1641` → `:1674`), `repairWorkingFileTokenTotals` (`:2174`)                                   | `_runtime` worktree/stopReason; root and step harness/model; token totals                                         | P4: via the join (summary needs root harness/model); repair writes `run.json`                                                                                             |
| `InlineChildRunResolver.resolve`/`inlineAddressOf` (`:53`, `:161`)                                                                                                                                  | **parent** step records; leaf existence                                                                           | P4 parent; leaf existence = `run.json` exists                                                                                                                             |
| `InlineProjectionService.loadRunSession` (`:1183`), `reresolveClient` (`:1553`) via the `readRunFile` port (`WorkflowOrchestrator.ts:586`)                                                          | child steps/groups/finalStep                                                                                      | P4: via the join; run-mode sessions become editable (§8.3)                                                                                                                |
| `StepChildRunLister.recordedAttempt` (`:105`)                                                                                                                                                       | **parent** records                                                                                                | P4 parent                                                                                                                                                                 |
| `ActiveDescendantScanner.listActiveDescendants` (`:83`, private `scanDescendants` `:55`) → `GlobalWorkflowStatusService` (`:320–356`), retention, trash                                             | `_runtime`, `steps.length`, parent step name                                                                      | P4: runtime from `run.json`; step count and names via the join, read only for rows that are reported (cached root)                                                        |
| `ExternalRunWatchCoordinator.setupExternalRunWatching` (`:351`), `watchChildRows` (`:267`)                                                                                                          | `steps.length`; watchers on every child `workflow.ctrlyoke.json`                                                  | P4: watch `run.json` plus the root run file                                                                                                                               |
| `ExternalExecutionResolver.resolve` (`:104`; `isWorkingFile` `:283` requires `startedAt` and `steps`)                                                                                               | `_runtime.executionState`                                                                                         | P4: read `run.json` for a child address (the shape check would reject it)                                                                                                 |
| `WorkflowLineageRepository.isReferencedAsPriorContext` (`:1195`)                                                                                                                                    | child `priorContext` (root and steps)                                                                             | P4: joined children's definitions live in the root file, which this already scans; the child walk keeps self-contained files                                              |
| `RunBundleExporter.writeChildRuns` (`:667`) / `RunBundleChildImporter.importChild` (`:79`)                                                                                                          | whole child file                                                                                                  | P4: export and import `run.json` (§3.7)                                                                                                                                   |
| `RunLaunchContextReader.readVerifiedLaunchContext` (`:92`), `readRunLaunch` (`:165`)                                                                                                                | anchor located from `dirname(manifest)/workflow.ctrlyoke.json` (`:92–110`)                                        | P4: keeps that path as the anchor key (lexical, `childDefinitionAnchorLayout`); adds the strict hash mode (§3.4)                                                          |
| `AddressedPriorContextResolver.resolveParent` (`:197`, address and launch context `:217–228`)                                                                                                       | own address parsed from `dirname(manifest)/workflow.ctrlyoke.json`; parent scope from the verified launch context | P4: parse the address from the manifest path (`parseRunTreeArtifactPath`); `parentScope.definitionRevision` of a child parent is its child-local timeline revision (§5.5) |

#### CLI, MCP and dashboard host

| Consumer                                                                                                                                                                                                | Reads                                                                                        | Needs                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `HistoryInspectionCommands.readRunWorkingDefinition` (`:2311`) for `history show`/`steps --child` (`:644`, `:1320`)                                                                                     | step names/prompts/runtime, finalStep                                                        | P4: via the join                                                                                                |
| `HistoryInspectionCommands` `history search --this-workflow` (`:1674–1689`)                                                                                                                             | `CTRLYOKE_WORKING_FILE` through the three-level `parseWorkingFileAddressFromPath`            | P4: the tree-aware parser (only the root key is used); today it already rejects every child path                |
| `CliSubWorkflowLevels.resolveCliSubWorkflowLevels` (`:22`, `run --json`)                                                                                                                                | steps, finalStep, `_runtime.finalStep`                                                       | P4: via the join (records only, so `run.json`)                                                                  |
| `mcp-server.ts` `resolveExecutionRoot` (`:1081`), `resolveCallingContext` (`:1101`), `requireRunAddress` (`:3066`), `resolveSelectedRun` (`:3099`), `resolveRun` (`:3254`), `readAttachedRun` (`:3297`) | `CTRLYOKE_WORKING_FILE`; whole file with a `WORKFLOW_DEFINITION` schema check                | P4: the env var names `run.json` (§8.2); `parseRunAddressFromWorkingFile` accepts it; reads go through the join |
| `mcp-server.ts` `assertGroupMemberMayReadDescendant` (`:3225`), `readLiveChildRun` (`:1575`), `handleWorkflowStatus` (`:1715`), `handleReadOutput` (`:2753`)                                            | attached/selected run's steps and runtime                                                    | P4: via the join                                                                                                |
| `mcp-server.ts` `handleAppendStep`/`handleStepEdit`/`handleStepRemove`/`handleStepsReorder` (`:2049`/`:2324`/`:2473`/`:2506`)                                                                           | root `harness`, whole file for `materializeAppendStep`                                       | P4: via the join, then the child arm (§6)                                                                       |
| `UndoRedoCoordinator.resolveUndoExecutionWorkspace` (`src/ui/UndoRedoCoordinator.ts:467`)                                                                                                               | `_runtime.worktree` up the chain                                                             | P4 runtime                                                                                                      |
| `PromptEditorSupportService.buildPriorContextContent` (`src/ui/PromptEditorSupportService.ts:1583`)                                                                                                     | shown child's steps                                                                          | P4: via the join                                                                                                |
| `WorkflowOrchestrator.isRunInFlight` (`:4280`)                                                                                                                                                          | resident status, a foreign lock that `lockCovers`, the addressed run file's `executionState` | P4: counts `executingChildren` and the in-process `RunTreeLockHost` (§7.3)                                      |

The search worker, `RunOutputResolver`, usage folding, the deep scanner, `ChildRunDeleter` and the
shown-child watch read only manifests and timelines, so they need no change. The one exception is
the shown-child watch's file list (`ExternalRunWatchCoordinator.ts:231-263`), which gains the
root run file so that follow-ups written by another process re-publish the view.

### 1.4 Finding: inline step and group ids are not stable

Every id a child's runtime is keyed by is recomputed from the current topology, never stored:

- `withPositionalStepIds` (`StepIdentity.ts:180`) numbers steps `p<n>`/`p<n>.<m>` from the
  current `parallelGroups` (`positionalStepIds`, `:144`). `projectInlineDefinition`
  (`src/core/InlineProjection.ts:26`) calls it after flattening and names groups `inline-<k>` by
  their order (`:46`). `toAuthoredInlineDefinition` (`:61`) and so `replaceInlineWrapper`
  (`:152`) strip all nested `_runtime` (`stripInlineDefinitionRuntime`,
  `src/utils/InlineWorkflowDefinitionWalker.ts:117`).
- The launch normalizes with `normalizeInlineWorkflowDefinition`, whose prompt and script builders
  drop `_runtime` (`buildPromptStepFromSource`/`buildScriptStepFromSource`,
  `src/core/WorkflowRootNormalization.ts:73–98`; only the workflow-step builder copies it,
  `:116`), and whose `flattenParallelItems` → `normalizeParallelGroupTopology` mints a **random
  UUID** per group (`ParallelGroupTopology.ts:301`). So today a child copy's group ids are UUIDs
  while the projection of the same body calls them `inline-<k>`, and a second build of one body
  gives different group ids.
- An MCP `parallelWithCurrent` promotion (`RunContinuationService.appendStepsToActiveParallelGroup`,
  `:762–788`, `promoteStepToParallelGroup`, `ParallelGroupTopology.ts:1174`) turns the running
  sequential step `p3` into the first member of a new group. A recomputed id calls it `p3.1`; the
  new group's id is a UUID (`groupParallelGroupSteps`, `:1161`) that no recomputation reproduces.
  The step's `run.json` runtime key, `activeParallelGroup.groupId`, any grandchild segment named
  `p3` and any open inline view address through `p3` would all be orphaned.
- A live queue's `mergeDiskSteps` (`PromptQueue.ts:1970`) matches memory to disk by `stepId`
  (`memoryById`), and `adoptDiskParallelGroupPromotion` (`:2108`) by
  `candidate.id === diskRuntime.groupId`. Rebuilt ids that moved would lose the running step's
  runtime and its condition results.

§2 makes the ids stable.

## 2. Stable inline ids

### 2.1 Where an id lives

**Decision** (the spec Decision's direction; no blocker found):

- An inline **queue step or parallel member** carries `_runtime: { stepId }` in the run file's
  inline body. A step of a single-step shorthand carries none: it is the definition root, where
  `_runtime` is forbidden by the schema (`inlineWorkflowDefinition.not`), and its id is always
  `p1`. An append to a shorthand turns it into the `steps:` form (as `toAuthoredInlineDefinition`
  already does), where each step then carries its id.
- An inline **`parallel` item** carries `_runtime: { groupId }`.
- A `finalStep` carries none: it is addressed as `finalStep`/`final-<pass>`, never by id.
- Ids are per definition: each nested body has its own namespace, as positional ids have today.

Why `_runtime` rather than a new key:

- `withPositionalStepIds` already keeps a step's existing `_runtime.stepId`, and
  `findInlinePathStep` (`InlineProjection.ts:125`) and `resolveChildSegmentStep`
  (`src/utils/ChildRunSelector.ts:82`) already resolve by it.
- Every authored exit already strips nested `_runtime` (§2.2), so no new strip code is needed.
- The definition anchor hashes nested `_runtime`: `extractRunDefinition`/`definitionStep`
  (`src/utils/RunDefinitionAnchor.ts:193–232`) remove only each top-level step's `_runtime`. The
  ids are therefore anchored and committed atomically with the definition that contains them,
  like the planned `resolvedWorkflow`: an outside edit of an id makes the run `CHANGED_OUTSIDE`.

The alternative, an id list in `run.json`, cannot commit atomically with the root write (two files
under two locks); a crash between them leaves runtime keyed by ids the definition does not hold.

### 2.2 Run-file only

**Validation.** `inlineForbiddenKeyIssues` (`src/core/PromptFileParser.ts:187`) gains a
`runFile` option. In run-file mode it accepts a step-boundary `_runtime` whose only key is a
non-empty string `stepId` (not on a `finalStep`), and a `parallel`-item `_runtime` whose only key
is a non-empty string `groupId`. Any other `_runtime` content (a `sessionId`, a `childRun`) stays
refused, and definition boundaries stay strict. Run-file mode is set only where run storage is
read:

- `PromptFileParser`'s text path, which already derives `workingFile` from the path
  (`parseWorkingFileAddressFromPath`, `:763–775`) and passes it to `validateInlineWorkflow`
  (`:968`);
- `PromptFileLoader.reloadFromWorkingFile` (`:441`), through a new `StepValidationOptions.runFile`
  that is always set there. The existing `workingFile` flag cannot carry it: the loader turns
  that off when it loads to run (`refuseEmptyInlineWorkflows`).
- any check on a wrapper step a client writes back into a run file (the step editor's
  `updatePromptInQueue` path), because the body it was shown round-trips its ids. That wrapper is
  unstarted (`assertStepMutable`), so nothing keys on those ids yet.

Everything that takes authored input stays strict: MCP's `inlineForbiddenKeyErrors`/`inlineWorkflowErrors`
(`src/mcp-server.ts:709`, `:716`, `:756`), queueing a workflow
(`WorkflowOrchestrator.inlineSubWorkflowSource`, `:2704`), the inline commit
(`commitInlineWrapper`, `:4676`, whose body has already been stripped by
`toAuthoredInlineDefinition`), the Test run check (`:4797`) and every authored file load. An
authored file therefore cannot carry an inline id.

**Schema.** Step `_runtime` is already declared (`promptRuntimeMetadata` holds `stepId`).
`parallelGroupItem` (`schemas/workflow-schema.json:857`) is closed, so it gains an optional
`_runtime: { groupId }`, described as written by ctrlyoke in run files only. This is additive
(`npm run schema:update`, no `schema:bump`). Without it a run file's text validation would warn
about an unknown key.

**Stripped at every exit.**

| Exit                                                | Strips through                                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Save, Save As, template save, bundle `DEFINITION`   | `buildAuthoredWorkflow` → `copyAuthoredInlineDefinition` allow-lists                                                |
| Extract to file                                     | `toAuthoredInlineDefinition` (`src/core/InlineWorkflowExtract.ts:449`)                                              |
| `seedNewRun` (Re-run, New Run (Don't Start))        | `stripStepRuntime` → `withoutInlineRuntime` (`WorkingFileManager.ts:1682–1691`, `WorkflowStepSanitizer.ts:117–140`) |
| Timeline snapshots (`initialDefinition`, revisions) | `stripStepRuntime`                                                                                                  |
| Definition-mode inline commits (unstarted wrappers) | `toAuthoredInlineDefinition` via `replaceInlineWrapper`                                                             |

The bundle `RUNTIME` entry is the raw run file, so an exported run keeps its ids. A seeded run's
bodies get fresh positional ids from the writer (§2.3), which is what "stripped by `seedNewRun`"
amounts to.

### 2.3 Assigning ids

One pure, idempotent helper, `withInlineIdentities(definition)` in a new Node-free
`src/core/InlineIdentity.ts` (the dashboard bundles it, like `StepIdentity.ts`), walks every
inline body at every depth (`visitInlineDefinitionBoundaries`). It keeps every id present and
fills the missing ones:

- A body with no ids gets the positional ids it has today: `p<n>`, `p<n>.<m>` and `inline-<k>`
  in order. Phase 2–3 bodies therefore get exactly the ids their projection and segments used.
- A body with some ids gives each missing step `p<N+1>`, where N is the highest leading integer
  of any `p` id in that body, and each missing group `inline-<G+1>` likewise.

It is applied by the two anchored run-file writers, right before `prepareRunFileForWrite`:
`WorkingFileManager.writeWorkingFileAtomicTo` (`:589`) and `RunContinuationService`'s
`writeWorkingFileAtomic` (`:1816`). No run-storage file (draft or run) is then written with a body
missing ids. Raw runtime writers (`stopInterruptedRunFile`) copy the body as it is.

Memory may hold a body without ids that disk holds with them. That is safe:

- The fill is deterministic, so a body that only ever received filled ids gets the same ids
  wherever it is filled.
- Ids that differ from a fill (after a transaction) exist only after a root revision bump. A
  local definition write built on the older memory is then refused and resynced
  (`persistDefinitionMutation`); the probe in the spec pins that.
- Every launch builds from the wrapper as the root run file holds it (§4.4), never from the
  dispatching queue's memory.

**Transforms mint ids through an allocator.** The extracted transforms (§6.2) take an
`InlineIdAllocator { stepId(), groupId() }`. The top-level statics keep today's UUIDs
(`ensureStepIds`, RCS `:756`; `groupParallelGroupSteps`' `crypto.randomUUID()`); the child arm
passes `inlineIdAllocator(joined)`, which returns next-unused ids as above. `promoteStepToParallelGroup`
gains the group id as a parameter (`groupParallelGroupSteps` already accepts one).

**Reuse.** "Highest plus one" can hand out a removed step's id again when it was the highest. Only
a pending step can be removed, and in phase 4 a pending step in a child has no runtime and no
`children/<id>/` directory: rewinding inside a child is refused (Q4). Lifting Q4 later needs a
high-water mark in `run.json`.

### 2.4 Promotion keeps the running step's id

For `parallelWithCurrent` in a child (§6), `promoteStepToParallelGroup` copies the running step
unchanged, so it keeps `_runtime.stepId: "p3"`. The new member gets `p<N+1>`, and the new group
`inline-<G+1>`, written as `_runtime.groupId` on the new `parallel` item and recorded as
`run.json`'s `runtime.activeParallelGroup.groupId`. After the commit:

- the rebuilt child still has `p3` (not `p3.1`) and the same group id, so the child's live queue
  (`mergeDiskSteps`, `adoptDiskParallelGroupPromotion`) and `reconcileAndCloseParallelGroup` keep
  matching;
- `stepRuntime.p3` and any `children/p3/` attempt still belong to that step;
- an open inline view address through `p3` still resolves.

### 2.5 What changes in the inline helpers

- `projectInlineDefinition` takes a group's id from its item's `_runtime.groupId`, falling back to
  `inline-<k>`. Step ids already survive `withPositionalStepIds`.
- `toRunInlineDefinition(projection, original)` and `replaceInlineWrapper(…, { keepIdentities: true })`
  are the id-preserving variants the transaction uses. They keep exactly `_runtime.stepId` on each
  step and emit `_runtime.groupId` on each `parallel` item, and strip everything else.
  `toAuthoredInlineDefinition` stays the authored conversion.
- The child builder reads the body's identities first (`readInlineIdentities`, flat order, the
  order both normalization and projection use), normalizes, then applies them to the flat steps
  and groups (§4.1). This also ends today's UUID/`inline-<k>` divergence.
- `withPositionalStepIds` keeps its role for top-level files and as the fill for a shorthand's
  `p1`.

### 2.6 Segments

`formatChildRunSegment` keeps a non-UUID id verbatim (`ChildRunSelector.ts:36–58`), so a deeper
segment is now the launching step's **stable** inline id. Phase 2 note §3 ("the positional id of
the launching step in the child's definition") reads "the launching step's stable inline id". The
format is unchanged, a grandchild path stays valid when its parent child's topology changes, and
"Runs of this step" across runs is still level-1 only, since `seedNewRun` renumbers.

### 2.7 Run files without ids

A phase 2–3 root run file has bodies without ids. Projection fills them positionally on read, and
the next anchored write persists the same ids (§2.3), so an existing grandchild segment still
resolves. The write changes the definition hash, which the anchored writer records as its own
write. The phase 2–3 children under such a root are legacy (§3.6), so no runtime is keyed by a
filled id.

### 2.8 Persisted-format impact

The run file (schema 4) gains content only inside inline bodies. The latest release (v0.10.0) has
no sub-workflow steps, so no released reader can load a run file that has inline bodies at all.
The change is additive, needs no bump, and the anchor format (1) is unchanged.

## 3. `run.json`

### 3.1 Shape

```ts
// src/types/SubWorkflowTypes.ts
/** `children/<seg>/<attempt>/run.json`: a joined child run's execution state, never its definition. */
export interface ChildRunState {
  /** `PERSISTED_STORES.CHILD_RUN_STATE`; stamped and guarded on every write. */
  schemaVersion: number;
  /** `WorkingFile.startedAt` of the joined view. */
  startedAt: number;
  /**
   * The root `_runtime` a self-contained child file holds today, minus the fields the
   * launch record now owns (`settingsDefaultedKeys`, `cliVarNames`) and `schemaVersion`.
   */
  runtime: Omit<
    WorkingFileRuntime,
    "schemaVersion" | "settingsDefaultedKeys" | "cliVarNames"
  >;
  /** Each queue step's `_runtime`, keyed by its stable inline id (§2). Absent: only its id. */
  stepRuntime: Record<
    string,
    PromptRuntimeMetadata | SubWorkflowRuntimeMetadata
  >;
  /** The `finalStep`'s own `_runtime` (e.g. its `childRunsByPass`), when it has one. */
  finalStepRuntime?: PromptRuntimeMetadata | SubWorkflowRuntimeMetadata;
  /** Child-local timeline revision, starting at 1 (§5.5). */
  timelineRevision: number;
  /** `runDefinitionHashOf` the built definition `timelineRevision` names (§5.5). */
  definitionHash: string;
}
```

- **Keys are stable ids** (§2). A step that has runtime keeps its id for the life of the
  definition, so a key can only go stale by removal of a pending step, which has no content. The
  transaction checks it anyway (`assertInlineIdsPreserved`, §6.3).
- **The joined `definitionRevision` is the root run file's.** It is the optimistic-concurrency
  token every child mutation is checked against. It is coarse (Q8): a root edit to an unrelated
  pending step also moves it. The child's timeline uses `timelineRevision` instead (§5.5).
- `results` and the other in-memory `QueueState` fields stay in memory, as for a top-level run.

### 3.2 Which children are joined (**Decision**)

The spec Decision: phase 4 converts inline children only. Precisely, a child is **joined** when
its wrapper is inline and its parent is the root or a joined child. Then the root run file holds
its definition (§4.2), and the spec's "parent run file" is the root.

| Child                                       | Layout until phase 5                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Joined (launched by phase 4 code)           | `run.json` (+ derived `workflow.ctrlyoke.json` until 17b), `manifest.json`, …                                        |
| File child (`workflow: <path>`)             | Self-contained `workflow.ctrlyoke.json` (phase 2), live code                                                         |
| Any child below a file child, inline or not | Self-contained, live code: its definition home would be a file child's copy, which phase 5 moves into the parent run |
| Inline child written by phases 2–3          | Self-contained, **legacy** read-only (§3.6)                                                                          |

The kind is fixed at launch and recorded: a joined child's launch context has `definitionInputs`;
a self-contained child's has none. `ChildRunStore.readRunFile` dispatches on it. Within a
self-contained child the existing behaviour stays, including own-execution MCP edits of its copy
(`ownExecutionOf`) and the `ChildRunDirectActionError` refusals; phase 5 converts them.

`WorkflowPaths` gains `CHILD_RUN_STATE_FILE_NAME = "run.json"` and `childRunStatePath(root,
address)`. `runAddressFilePath` keeps returning the `workflow.ctrlyoke.json` path for a child
address; only `ChildRunStore`, the self-contained reader and (until 17b) the derived-copy writer
call it with a child address (§10). `parseRunAddressFromWorkingFile` (`WorkflowPaths.ts:932`) also
accepts a `run.json` path, so `CTRLYOKE_WORKING_FILE` can name it (§8.2).

### 3.3 The launch record

The launch record goes in the child manifest's `launchContext` (`ChildRunLaunchContext`,
`SubWorkflowTypes.ts:203–238`) as one new optional field (Q1, accepted).

```ts
export interface ChildRunLaunchContext {
  // …existing fields; parentScope.definitionRevision is the parent's timeline revision at launch
  /** What the launch built a joined child's definition from, besides the wrapper (§4). */
  readonly definitionInputs?: ChildDefinitionInputs;
}
export interface ChildDefinitionInputs {
  /** This record's own format, so a later build reads older records. */
  readonly version: 1;
  /** `CHILD_DEFINITION_BUILDER_VERSION` of the builder that built it (§4.4). */
  readonly builderVersion: number;
  /** The parent root as `layerInlineRoot` saw it: its inheritable keys and `vars` only. */
  readonly inherited: InheritedParentRoot;
  /** The host's variable overrides (the CLI's `--var`), re-applied after layering. */
  readonly hostVars: Readonly<Record<string, string>>;
  /** What `populateSettingsDefaults` returned at launch; each one overwrites its key (§4.1). */
  readonly settingsDefaults: Readonly<Record<string, unknown>>;
  /** The dispatch-substituted display name (it depends on vars and the step's position). */
  readonly displayName: string;
  /** sha256 of the wrapper's inline body at launch, ids stripped (§4.4). */
  readonly wrapperBodyHash: string;
  /** `runDefinitionHashOf` the definition the launch built (§4.4). */
  readonly builtDefinitionHash: string;
}
```

Why the manifest:

- **It is already anchored.** The anchor's `launchContextHash` (`RunDefinitionAnchor.ts:89`) is
  checked by `readVerifiedLaunchContext`, and `promoteChildRun` already records it. The record
  sets security-relevant values (`toolPermissions` from settings, inherited
  `trustedExternalRoots`); the hash protects them with no new anchor field.
- **It is written once and never changes,** like the rest of `launchContext`. `run.json` is
  rewritten on every flush, and each writer would have to carry the record forward.
- **Resume already reads it.** `SubWorkflowLauncher.launch` (`:186`) reads the recorded context
  to keep the ancestor chain.

The cost: manifest rewrites spread the current manifest (`WorkflowTimelineTypes.ts:123–124`;
`TimelineRecorder.writeManifestDirect`, called at `:106`, `:284`, `:481`), so every rewrite
carries the record. `inherited` and `settingsDefaults` hold whole `hooks`, `toolPermissions`,
`mcpServers` and `vars` objects, so the manifest grows by **kilobytes** per joined child, not
bytes. That is acceptable for a file rewritten per settlement, not per token. It is additive under
timeline schema 3.

### 3.4 Trust rule (**Decision**)

`verifyLaunchContextAnchor` (`RunDefinitionAnchor.ts:313–336`) returns `trusted: true` for an
anchor with no `launchContextHash` (`:333–335`), because a released ctrlyoke rewrites root anchors
without it. A joined child has no definition of its own, so its launch record is the only thing
choosing its settings, and that leniency would let a sandboxed agent forge or edit a
`children/x/1/` directory with an unhashed anchor and choose its own defaults.

- `verifyLaunchContextAnchor` gains `{ requireHash: true }`. With it, a missing hash is
  `trusted: false` ("the launch record is not anchored"). `ChildRunStore` uses it for every
  joined child, at every level of the chain.
- No released ctrlyoke writes a child anchor (sub-workflows are unreleased), and phase 4 launches
  always pass `launchContextHash` (`promoteChildRun` does today), so a missing hash on a joined
  child means tampering or an anchor ctrlyoke did not write.
- A child whose launch context is missing, unverifiable, unhashed or has no `definitionInputs` is
  never rebuilt for execution or mutation. `ChildRunStore.readJoined` returns it with
  `trusted: false`. It can be displayed (from the derived copy while one exists, otherwise from
  the manifest's `initialDefinition` with "definition unavailable"). Continue and mutation refuse
  it.
- The anchor stays keyed by the child's `workflow.ctrlyoke.json` path even after that file is gone:
  `childDefinitionAnchorLayout` is path arithmetic (`WorkflowPaths.ts:869`), so no anchor moves. A
  joined child's anchor records `launchContextHash` and the definition of an empty run (`{}`).

### 3.5 Schema and versioning

- New store `PERSISTED_STORES.CHILD_RUN_STATE` (`"child-run-state"`), `CURRENT_SCHEMA_VERSIONS`
  1, plus a `STORE_LABELS` entry (`src/utils/PersistedSchemaGuard.ts:58`, `:84`). `ChildRunStore`
  writes through `assertWritableSchema`. A newer `run.json` can be displayed through the join,
  but it cannot be continued or mutated; the transaction refuses it before taking any lock.
- The run file (schema 4) gains the inline ids (§2.8). A root run's wrapper body is otherwise
  ordinary definition.
- The timeline (schema 3) gains `launchContext.definitionInputs` and `SubWorkflowOutput.stepCount`
  (§8.5). Both are optional.
- Sub-workflows are unreleased, so `run.json` is a new format, not a migration. From the first
  release that ships it, it follows "Persisted state" in `CLAUDE.md`.
- `docs/reference/run-files.md` (generated) gains a `run.json` section in phase 6.

### 3.6 Inline children written by phases 2–3 (development data)

An **inline** child directory with `workflow.ctrlyoke.json`, no `run.json` and no
`definitionInputs` is **legacy** (Q2, accepted). `ChildRunStore.readJoined` returns its file as
it is, tagged `legacy: true`, through the existing anchored read, and every reader displays it
unchanged. Continue (D6 included), mutation, undo and "+N follow-ups" treat it as read-only. D6
finds a legacy record and launches a new attempt instead (`resolveRecordedChildRun` already does
this for an unreadable record).

It cannot be migrated: a child copy may legitimately differ from its parent wrapper, because MCP
own-execution appends edited only the copy (§1.1). The legacy branch is deleted in phase 6. A
**file** child with the same files is not legacy (§3.2).

### 3.7 Bundles

Export writes a joined child's `run.json` under a new entry, `RUN_BUNDLE_FILES.CHILD_STATE`
(`"child-state.json"`), and its manifest with `definitionInputs`. The bundle's own descriptor is
already called `run.json` (`RUN_BUNDLE_FILES.BUNDLE`, `src/types/RunBundleTypes.ts:19`), so the
on-disk name is not reused inside a bundle. A self-contained child keeps its `RUNTIME` entry (the
whole child file). Import recreates the tree and anchors each child's launch context
(`publishAnchoredRun` with a child path, as today). The root's `RUNTIME` entry is the raw run
file, so its inline ids survive. The bundle format (2) gains an entry type that older importers
ignore; an older importer already drops children.

## 4. Rebuilding the definition on load

### 4.1 The one builder

```ts
// src/core/ChildDefinitionBuilder.ts (pure, Node-free, shared by host and webview preview)
export const CHILD_DEFINITION_BUILDER_VERSION = 1;
export function buildChildDefinition(
  wrapper: SubWorkflowStep, // inline: `workflow` is the run-file body, ids included
  inputs: ChildDefinitionInputs,
  options: { testIsolation?: boolean }
): PromptFile;
```

It runs exactly the launch pipeline of §1.1, in the same order, with no other inputs:

1. `readInlineIdentities(wrapper.workflow)`, then `normalizeInlineWorkflowDefinition`, then
   `applyInlineIdentities`: each flat step gets its stable `_runtime.stepId` and each group its
   stable id (§2.5).
2. `layerInlineRoot(inputs.inherited, normalized, inputs.hostVars)`. The host vars go into the
   same parameter the materializer and the preview already use, so `mergeCliVarsIntoWorkflow` no
   longer runs on a joined child.
3. `name = inputs.displayName`.
4. `withPositionalStepIds` (it fills only a shorthand's `p1`), then `isolateDescendantWorktree`
   when `testIsolation` is set.
5. `normalizeParallelGroupTopology` and `stripViewOnlyWorkflowStepFields`, as `writeNewDraft`
   does.
6. `Object.assign(root, inputs.settingsDefaults)`, exactly as the launch applies
   `populateSettingsDefaults`' result (`PromptFileLoader`, `Object.assign(promptFile, defaults)`).
   Each recorded key **overwrites** the built value. That matters for `toolPermissions`: for a
   partial authored object, `populateSettingsDefaults` (`PromptFileLoader.ts:675–772`, merge at
   `:744–770`) returns a merged object that spreads the authored one and fills `mode`,
   `allowedTools` and `deniedTools` from settings. "Apply only where undefined" would drop those
   settings-sourced tool rules. Q3 refuses root settings edits on a started child, so no
   follow-up can change a key the record overwrites. `_runtime.settingsDefaultedKeys` is set to
   the record's keys, and `cliVarNames` to the keys of `hostVars`.

`settingsDefaults` is computed once at launch by `populateSettingsDefaults` over the result of
steps 1–5, then recorded.

### 4.2 Walking a path

```ts
// src/core/orchestration/ChildRunStore.ts
rebuildChain(rootFile: WorkingFile, address: ChildRunAddress, contexts: ChildRunLaunchContext[]):
  { definitions: PromptFile[] }  // one per level, outermost first
```

- Level 1: find the wrapper in the root run file by the 12-hex segment
  (`resolveChildSegmentStep`), or `final-<n>` → `finalStep`. Build it with level 1's inputs.
- Level _k_: find the wrapper in level _k − 1_'s **built** definition by stable id, or
  `final-<n>`. Build it with level _k_'s inputs.
- Every level must be joined (§3.2). A level without `definitionInputs` stops the walk: the
  address is self-contained from there on, and `readRunFile` hands it to the self-contained
  reader.
- A missing or non-inline wrapper at a level whose launch record says joined makes the child
  **orphaned** (the root was re-seeded or tampered with). It is then read-only, its definition is
  the manifest's `initialDefinition`, and the notice is
  `INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING` (new). ctrlyoke's own guards never produce it: a
  started wrapper cannot be removed.
- Stable ids keep a deeper segment valid while the body changes (§2.6).

### 4.3 The launch builds in memory

The launch computes the inputs, calls `buildChildDefinition`, and loads the result straight into
the child's `PromptQueue`. `createChildRunDraft` and the staging working file are replaced, for a
joined child, by a staging `run.json` (the initial runtime) plus the manifest, which are renamed
onto the attempt exactly as today (`promoteChildRun`'s retry loop is unchanged). Until 17b the
staging dir also holds the derived `workflow.ctrlyoke.json` (§5.3). The publish anchors the launch
context with its hash.

### 4.4 Proof obligations (rebuilt == launched)

1. **Purity.** `buildChildDefinition` reads only its arguments: no settings, clock, environment or
   disk. It sits in a Node-free module with no `ConfigurationUtils` import; add it to the
   source-graph guard that keeps those modules Node-free.
2. **One pipeline.** The launch and every load call the same function. The launch's own
   `PromptQueue` load takes its definition from it.
3. **Same wrapper.** Every launch (first launch, a new attempt, a `finalStep` pass, a parallel
   member) builds from the wrapper as the root run file holds it. It reads that file anyway to
   allocate the attempt (`promoteChildRun`, `:1438`). The dispatching queue's memory can lack a
   just-committed follow-up or the ids the writer filled. A later rebuild reads the current
   wrapper, which differs only by follow-ups below the executed steps (§6.3).
4. **Checked, not assumed.** At launch, record `wrapperBodyHash` (the body with ids stripped) and
   `builtDefinitionHash` (`runDefinitionHashOf`, `RunDefinitionAnchor.ts:943`). On load, when the
   current body hashes to `wrapperBodyHash`, the rebuilt hash must equal `builtDefinitionHash`. A
   mismatch is a `Log.warn` once per run, naming both hashes and both builder versions; the child
   stays trusted and runs with the rebuilt definition. A later builder may legitimately differ, and
   the trust question is answered by the anchored inputs, not by the hash. The root revision is
   not used for "unchanged since launch": for a level ≥ 2 child, `parentScope.definitionRevision`
   is its parent's child-local timeline revision, and any unrelated root edit moves the root's.

**Tests.**

- _Shadow equality (15b)._ `assertChildJoinMatchesLegacy` (`src/test/helpers/childRunTree.ts`)
  walks every joined child after each scenario in `subWorkflowHost.integration.test.ts` and
  `cli-subworkflow.integration.test.ts`. Defined in §11, step 15b.
- _Unit cases:_
  - single-step shorthand, and a shorthand turned into `steps:` by an append;
  - multi-step with parallel groups (group ids equal the body's);
  - final-step-only;
  - `vars` from parent, inline and `--var`;
  - a parent `toolPermissions` with a partial object: the rebuilt value is the merged one;
  - `trustedExternalRoots: null`;
  - `priorContext` in run form vs. step form;
  - a test-isolated tree;
  - depth 3 with a `final-<n>` level in the middle;
  - an explicit `harness` in the inline root beating an inherited one;
  - a body changed since launch: no hash check; an unchanged body with a different builder
    version: a warning, still trusted.
- _Settings change between launch and resume:_ the rebuilt definition keeps the launch values.

## 5. The join-on-read helper

### 5.1 API and location

`src/core/orchestration/ChildRunStore.ts` is Node-only and `vscode`-free, because the CLI and MCP
import it. Its pure halves (`joinChildRun`, `splitChildRun`, `buildChildDefinition`) live in
`src/core/ChildDefinitionBuilder.ts`.

```ts
export interface JoinedChildRun {
  workingFile: WorkingFile; // definition + `_runtime` per step + root `_runtime`
  rootRevision: number;
  launch?: ChildRunLaunchContext;
  trusted: boolean; // launch context verified with its hash, inputs present (§3.4)
  legacy?: true; // phases 2–3 inline child (§3.6)
  orphaned?: true; // wrapper missing (§4.2)
}
export class ChildRunStore {
  static readJoined(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<JoinedChildRun>;
  static readState(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<ChildRunState>; // runtime only
  static writeState(
    stateRoot: string,
    address: ChildRunAddress,
    state: ChildRunState,
    options?: { skipLock?: boolean }
  ): Promise<void>;
  /** A run file of any kind: the plain read for a root or a self-contained child, the join otherwise. */
  static readRunFile(
    stateRoot: string,
    address: RunAddress
  ): Promise<WorkingFile>;
  static stamp(stateRoot: string, address: ChildRunAddress): Promise<string>; // root file + run.json + manifest
}
export function joinChildRun(
  definition: PromptFile,
  state: ChildRunState,
  rootRevision: number
): WorkingFile;
export function splitChildRun(workingFile: WorkingFile): ChildRunState;
```

- **The root run file is read through the existing verified read** (`readVerifiedWorkingFile`), so
  a tampered root makes every child under it untrusted. Each level's launch context comes through
  `readVerifiedLaunchContext` in strict mode (§3.4).
- **Cache.** The parsed root definition and each level's built definition are cached by the root
  file's stamp (mtime + size, taken before the read, as `RunSummaryCache` requires); manifests by
  theirs. A parent view with 50 child rows then parses the root file once. Nothing cached takes
  part in a revision check: the transaction reads under its locks.
- **`readRunFile(address)`** is what most readers call. They currently take
  `readWorkingFileFromDisk(runAddressFilePath(root, address))`, so the conversion is one call per
  site. **Contradiction** with the spec's "most stay unchanged": they keep their logic, but each
  one has to stop building a path.

### 5.2 Which readers switch, and which need more

- **Join, nothing else:** `PromptQueue.restoreFromWorkingFile`, `PromptFileLoader.reloadFromWorkingFile`,
  `readAddressedRunView`, `readRunFileSummaryFields`, `HistoryInspectionCommands.readRunWorkingDefinition`,
  `handleWorkflowStatus`, `handleReadOutput`, `resolveCallingContext`, `readLiveChildRun`,
  `assertGroupMemberMayReadDescendant`, `PromptEditorSupportService.buildPriorContextContent`,
  `InlineProjectionService.loadRunSession`/`reresolveClient`, `ChildRunRowReader.readAttempt`
  (stamp change), `CliSubWorkflowLevels`.
- **`run.json` only:** `resolveRecordedChildRun`, `SubWorkflowLauncher.withRecordedRun`,
  `UndoRedoCoordinator.resolveUndoExecutionWorkspace`, `OutputHistoryManager.loadHistory`'s
  runtime read, `ExternalExecutionResolver.resolve`, `WorkflowLockManager.stopInterruptedRunFile`,
  `ActiveDescendantScanner` (state first; it joins only for rows it reports).
- **Parent records:** `promoteChildRun`, `InlineChildRunResolver`, `StepChildRunLister`. Each
  reads the parent's step records. For a joined parent those come from the parent's `run.json`,
  `stepRuntime[id]` or `finalStepRuntime.childRunsByPass`. One helper,
  `readParentStepRecords(stateRoot, parent: RunAddress)`, replaces three hand-written reads.
- **Address and anchor only:** `AddressedPriorContextResolver.resolveParent` and
  `RunLaunchContextReader` parse the address from the manifest path, not from a
  `workflow.ctrlyoke.json` name.
- **More than a read:**
  - `WorkingFileManager` in child mode (§5.3);
  - the watcher (§5.4);
  - `RunContinuationService` and every mutation (§6);
  - bundles (§3.7);
  - the MCP attached run and `CTRLYOKE_WORKING_FILE` (§8.2);
  - integrity display (§5.6);
  - `anchorUnrecordedHistory` (self-contained children only).

### 5.3 `WorkingFileManager` in child mode

A joined child queue's `WorkingFileManager` is constructed with `childAddress` and **never writes
the child's definition into the root**:

- `readWorkingFile` → `ChildRunStore.readJoined`. A `trusted: false` result fails the load, with
  the reason in the error.
- `writeQueueState({ skipMerge })` reads the join, merges the disk steps (definition from the root,
  runtime from memory), sets `definitionRevision = max(root, memory)`, and writes
  `splitChildRun(...)` with `ChildRunStore.writeState`, under the `run.json` lock only. The root
  file is read without its lock: it is replaced atomically, so a read sees one whole version.
- **Derived legacy copy (15d → 17b).** Under the same `run.json` lock, each child write also
  writes `workflow.ctrlyoke.json` regenerated from the join, through the anchored writer, as the
  self-contained file today's readers expect. Its anchor is updated by that write, so readers'
  verification passes. The transaction regenerates it when it commits (§6.1 step 8). Nothing reads
  it to build state; it exists so that the ~40 unconverted readers keep working until 17a converts
  them and 17b stops writing it.
- A **definition mutation** on a child queue has a `definitionBase`. `persistDefinitionMutation`
  sends it to `ChildDefinitionTransaction.commitFromQueue(address, base, steps, groups,
finalStep)` (§6) instead of `writeQueueState`. The rejection-and-resync rule
  (`WorkingFileManager.ts`, inside `writeQueueState`) applies unchanged to the root revision.
- `updateWorkingFileProperties` on a child is allowed only during launch, which records the launch
  inputs. Afterwards it throws `ChildRunDirectActionError("edit settings")` (Q3).
- The queue's `workingFilePath` for a joined child is the `run.json` path from 17a on (until then
  the derived copy's path). That is what `CTRLYOKE_WORKING_FILE` and the stop/lease plumbing see
  (§8.2).

### 5.4 Live adoption

| Who must see a child follow-up       | How                                                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The root's live queue (any process)  | Its next runtime flush merges disk steps (the probe), with one change: `mergeDiskDefinition` (`PromptQueue.ts:3042`) also adopts the disk **`finalStep` definition**, keeping memory's `_runtime`. Today it adopts only `steps`/`parallelGroups` (§7.4) |
| A live child queue (this process)    | The transaction calls `WorkflowInstanceRegistry.findInstanceForRunAddress(child)?.mergeStepsFromDisk()` after it commits                                                                                                                                |
| A live child queue (another process) | The child's `PromptFileWatcher` watches the root run file as well as its `run.json` (outside the workspace it polls once a second, `PromptFileWatcher.ts:128`). It reloads while ACTIVE, as today                                                       |
| A resident idle child or root cache  | `reconcileResidentWithRunFile` covers a child address. A non-executing resident child is only a cache of the join (core instructions, "a resident that is not executing is only a cache")                                                               |
| Viewers                              | The root's `publishRunRevisionsToViewers` + `invalidateRunViews`, plus `refreshInlineProjections`, which re-resolves run-mode frames. Cross-process: the shown-child watch includes the root run file                                                   |

The child's live merge matches by stable id (§2.4), so the running step keeps its runtime and
condition results through a promotion committed by another writer.

### 5.5 Child timeline revisions and snapshots (**Decision**)

Attempts record the `definitionRevision` they ran under, and `RunOutputResolver` resolves an
attempt's step only when that number equals the active snapshot's
(`createAttemptReference`, `RunOutputResolver.ts:1811–1828`). `streamFromEvents` starts the active
snapshot at the manifest's `initialDefinition` with a hard-coded revision 1 (`:529–534`), and
`TimelineRecorder.commitDefinitionRevisionIfNewer` (`TimelineRecorder.ts:426–455`) appends a full
snapshot whenever the context's revision is above the manifest's.

If a joined child's timeline used the joined (root) revision, every unrelated root edit would
append a full child snapshot before the child's next output, and the child's first attempt would
record the root's revision (say 7) against an initial snapshot the resolver calls 1, so its
definition would not resolve. Instead:

- `run.json` carries `timelineRevision` (starting at 1) and `definitionHash`. The child queue's
  `DefinitionRevisionContext` (`WorkflowInstance.getDefinitionRevisionContext`, `:7557`; type in
  `OutputHistoryManager.ts:97–100`) uses `timelineRevision`, not the queue's joined
  `definitionRevision`.
- Each child write (and the transaction) compares `runDefinitionHashOf` of the built definition
  with `definitionHash`. Only a change bumps `timelineRevision` and updates the hash, so only a
  real change to the child's definition commits a snapshot.
- `RunOutputResolver`'s initial revision 1 stays correct, because a child-local counter starts at
  1 (as a self-contained child's own `definitionRevision` does today). A test pins it.
- `parentScope.definitionRevision` (the `$parent:` cutoff, `RunOutputResolver.ts:1849`) is the
  parent's **timeline** revision: the root's own revision for a level-1 child, the parent's
  `timelineRevision` for a deeper one. Its existing meaning is unchanged for level 1.

### 5.6 Integrity display

`inspectDefinitionIntegrity` for a joined child shows the **root's** verdict: a changed root
definition is a changed definition for every child. It also adds the launch context verdict. A
rejected change is restored from the root's anchor, through the existing flow on the root.

## 6. The child mutation arm

### 6.1 One transaction

```ts
// src/core/orchestration/ChildDefinitionTransaction.ts
export class ChildDefinitionTransaction {
  static mutate<T>(
    stateRoot: string,
    address: ChildRunAddress,
    expectedRootRevision: number,
    transform: (joined: WorkingFile, ids: InlineIdAllocator) => { workingFile: WorkingFile; result: T },
    options: { action: RunContinuationAction; allowActiveTarget: boolean; lineageRepository: … }
  ): Promise<{ result: T; definitionRevision: number; descriptorRevision: number }>;
}
```

Order:

1. **Preflight, no locks.** Refuse a newer `run.json` or root file, a legacy, orphaned, untrusted
   or self-contained child, or a pending rewind on the child (Q4).
2. **Locks.** Take `withFileLock(root descriptor)`, then `withFileLock(root run file)`, then
   `withFileLock(child run.json)`. This is the spec's "parent run file, then child `run.json`;
   never the reverse", with the root's descriptor first as in RCS. No other writer holds a child
   `run.json` lock while taking a root lock: child flushes take only their own `run.json` lock,
   and root flushes take only the root run-file lock. So there is no cycle.
3. **Read and check.** Read the root file under its lock, verified. Check the root revision against
   `expectedRootRevision` (`assertDefinitionRevision`). Refuse a root descriptor `pendingEdit` (a
   rewind of the root). Read the child's `run.json` and each level's launch context (strict),
   then build the join.
4. **Run the transform** with `inlineIdAllocator(joined)`. It is the same function the top-level
   static path runs on a `WorkingFile` (§6.2), so the guards come for free.
5. **Nested-path guard** (§6.3).
6. **Validate the new child definition.** Run `inlineWorkflowIssues` on the new body (run-file
   mode for the ids), `inlineForbiddenKeyIssues`, and the `maxSteps` check against the child's
   built root (`resolveWorkflowMaxSteps` + `resolveEffectiveMaxSteps`, as RCS does at `:740–752`).
7. **Commit.**
   - `toRunInlineDefinition(newChildProjection, oldBody)` (ids kept, §2.5).
   - `replaceInlineWrapper(level1Wrapper, deeperPath, body, { keepIdentities: true })`.
   - Write the root file through RCS's anchored `writeWorkingFileAtomic` with
     `definitionRevision + 1`. The root `_runtime` and every other step, the level-1 wrapper's own
     `_runtime` included, are copied from the disk read. That avoids
     `PromptQueue.replaceStepInOperation` (`:3254`), which resets `_runtime` to `{ stepId }`.
8. Write `run.json` (runtime from the transform, `lastActivityAt`, and a new `timelineRevision`
   and `definitionHash` when the built definition changed, §5.5) and, until 17b, the derived copy,
   under the `run.json` lock. Release the locks, then do the in-process nudges (§5.4).

The root's own live instance is never used for the write. Its queue would refuse a started
wrapper (`assertEditableDuringExecution`), and `replaceStepInOperation` would strip the wrapper's
runtime. The probe shows the file write is adopted correctly (spec "Phase 4 spike").

### 6.2 Reusing the top-level transforms

`RunContinuationService` already separates "read and lock" from "transform a `WorkingFile` and
check". Extract each transform as a pure function over `(source: WorkingFile, ids, …)`:

| Action     | Today                                                                | Transform extracted                                                                                                     |
| ---------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| append     | RCS `appendStepsToRun` `:416` (body to `:595`)                       | `transformAppend(source, tail, position, globalMaxSteps, ids)`: insert index, `immutablePrefixLength` (`:1797`), shifts |
| join group | RCS `appendStepsToActiveParallelGroup` `:624` (promotion `:762–788`) | `transformJoinActiveGroup(source, steps, ids)` (the child's `activeParallelGroup` comes from `run.json`)                |
| edit       | RCS `editStepAtRun` `:986`                                           | `transformEdit`: `assertEditableDuringExecution` (`:1007`), `assertStepHasRequiredContent`, positions                   |
| remove     | RCS `removeStepsAtRun` `:1065`                                       | `transformRemove`                                                                                                       |
| reorder    | RCS `reorderStepsAtRun` `:1145`                                      | `transformReorder` (`getReorderableStepIndices` `:233`, `assertPendingReorderIsSafe`)                                   |
| undo/redo  | `WorkingFileManager.syncStepsForUndoRedoAtRun` `:2864`               | `transformUndoRedo` (`assertUndoRedoPreservesExecutedSteps`, `src/core/UndoRedoStepGuard.ts:10`; §6.6)                  |
| finalStep  | `WorkingFileManager.updateFinalStepAtRun` `:2594`                    | `transformFinalStep` (refused once the child's final step has started, as `assertStepMutable`)                          |

The top-level statics call the same transforms after their own locks, with the UUID allocator, so
the guards are written once and top-level ids are unchanged. This answers the spike's question
"whether the guards work on a joined view without rewriting each one": they work, because the
joined view is a `WorkingFile`.

The in-flight rule follows RCS: a child in RUNNING/PAUSING/CANCELLING is refused unless
`allowActiveTarget` holds. That needs a live executor covering the child (`lockCovers`,
`WorkflowLockInspector.ts:217`), and either the child's own execution (MCP) or an in-process
instance that owns it.

### 6.3 The nested-path exception

This is the exception to the parent's started-wrapper guards. `commitInlineWrapper`
(`WorkflowOrchestrator.ts:4629`) refuses a started wrapper with `assertStepMutable`, and
`wrapperReadOnlyState` (`InlineProjectionResolution.ts:146`) does the same. Both keep refusing
every write except the transaction's. The transaction checks:

1. **Only the addressed body changed.** The new root file equals the old one except at the wrapper
   chain named by `address`, compared with `isDeepStrictEqual` on the definitions. Every other
   root step, every wrapper's non-`workflow` keys and every sibling inside the chain must be
   unchanged, ids included.
2. **Below the child's executed steps only.** Run `assertStartedStepPositionsPreserved(joinedBefore,
joinedAfter)` (`StepIdentity.ts:46`; it compares by `stepId`, now the stable id) and an
   executed-definition check on the child's joined steps (the body of
   `assertUndoRedoPreservesExecutedSteps`): no started or terminal step may change or move. The
   same applies to the child's `finalStep` once it has started.
3. **Ancestors too.** At every level above the target, the wrapper that leads to the target must be
   a started step of its own level, and its definition may change only inside its own `workflow`.
   Check 1 already guarantees that. To an ancestor, the change sits inside a step that has already
   run, which is what the spec allows.
4. **`assertInlineIdsPreserved`.** No existing step or group changes its id, and every id with
   content in `stepRuntime`, in `activeParallelGroup` or as a `children/<id>/` segment still names
   a step (or group) in the new definition.

A **definition-mode frame below a started ancestor** is editable through this arm too: a level-_k_
wrapper that has not launched yet, inside a level _k − 1_ child that is running or finished. To the
transaction it is a pending step of the level _k − 1_ child: the target is that child and the
transform is an edit of the pending step. Phase 3 shows such frames read-only; 18a lifts that for
exactly this case (§8.3).

### 6.4 Idle root, running root, other process

| Situation                                  | Definition write (follow-up queued)                                                                                                                             | Running the follow-up                                                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Root idle or terminal, no lock             | Transaction                                                                                                                                                     | Direct continue under this process's `RunTreeLockHost` (§7.2)                                                                                          |
| Root executing in this process             | Transaction. The root adopts on its next flush; the root revision moves, so a root edit in flight is refused and resynced (probe test 2)                        | **Refused** (Q6 reversed): "The parent run is running". D6 runs the follow-up if the root re-enters the step; otherwise the next parent run carries it |
| A child of this tree direct-continued here | Transaction                                                                                                                                                     | A second child joins the same `RunTreeLockHost` lease. Continuing the root is refused while the lease is held (Q7)                                     |
| Another process holds the tree             | Transaction. Definition writes need only file locks, so the root's executor in that process adopts on its next flush, and its child watcher picks up the change | Refused, as for any executing run (`lockCovers` + `ExternalExecutionResolver`). The composer's **Queue** works; **Run** is disabled                    |

The spec frames this as "a follow-up while the parent runs goes through that live parent". The
**definition write** never does: it always goes through the transaction, which the probe proves
safe. Execution of a child never overlaps the root's execution in phase 4.

### 6.5 Callers

- **`RunContinuationService`.** Each static, given a joined `ChildRunAddress`, delegates to the
  transaction with its extracted transform. `assertChildRunActionAllowed`
  (`ChildRunDirectAction.ts:66–77`) stops gating append, edit, remove and reorder on joined
  children. It keeps refusing rewind, Re-run and settings edits (Q3, Q4), and every direct action
  on a self-contained child (§3.2). The own-execution brand (`OwnChildRunAddress`,
  `ownExecutionOf`, `OWN_EXECUTION_ACTIONS` `:43–46`) then serves only self-contained children; it
  is deleted in phase 5.
- **Orchestrator.** `applyRunAddressedMutation` (`:6081`) stays typed `WorkflowRunAddress`. A
  run-mode INLINE address reaches `dispatchDefinitionMutation` through `targetsInlineProjection`.
  `InlineProjectionService.applyEdit` (`:798`) then stages the edit on a session queue built from
  the **join** (`createSessionQueue`, `:275`, with `_runtime`, `currentIndex` and `executionState`
  restored), so `PromptQueue`'s own guards run. A new `port.commitChildDefinition({ address,
body, expectedRootRevision })` commits it through the transaction, in place of `commitWrapper`.
  The refusal path (`sendCommitFailed`, `reresolveClient`) is unchanged.
- **MCP.** Unchanged entry points; the attached joined child routes to the transaction (§8.2).
- **CLI.** `append --child` and `step edit/remove/reorder --child` (§8.1).

### 6.6 Undo

- **Definition undo** is the webview's zundo history, sent as `UNDO_REDO_SYNC` with the full
  steps, groups and `finalStep` (`WorkflowStepHandlers.syncUndoRedo`). In a run-mode frame it
  reaches the inline arm of `WorkflowOrchestrator.syncStepsForUndoRedo` (`:7157`). The session
  queue is built from the join, so `PromptQueue.syncStepsForUndoRedo`'s
  `assertUndoRedoPreservesExecutedSteps` (`PromptQueue.ts:3626`) runs against the child's runtime.
  The commit is a wrapper replacement through the transaction, which re-checks the guard under the
  locks with `transformUndoRedo`. This is the spec's "wrapper replacement in the parent run".
- **Host-level undo first (16c).** The spike proves undo at the host: the orchestrator's inline arm
  driven by an `UNDO_REDO_SYNC` payload in a host test, with no webview. The dashboard router gate
  and the run-mode frame's zundo wiring wait for 18a/18b.
- A step's id survives undo: the undone list is the earlier one, ids included, so a redo restores
  the same id (and `assertInlineIdsPreserved` holds).
- **`runtimeArchive`** stays in the live child queue (spec). The session queue has its own, which
  is enough: an undo can only bring back a pending step, which has no runtime to restore.
- **Workflow-name and properties undo** in a run-mode frame are refused (Q3). The client gets
  `refreshDefinitionMutationView`, as for any refused undo.
- **File-change undo** (phase 3, `UndoRedoCoordinator`) is unrelated. It restores workspace files
  from a child attempt's snapshots, checks the root tree in flight (§7.3), and never touches a
  definition.
- **Zundo reset.** `RUN_VIEW_LOADED` for the acting client must not clear its history after its
  own commit. The transaction's commit republishes revisions first
  (`publishRunRevisionsToViewers`, core instructions) and the run-mode frame keeps the "identity
  before snapshot" order the root uses.

## 7. Resume and continue

### 7.1 D6 (the parent's step re-enters its child)

D6 is unchanged in shape (`resolveRecordedChildRun`, `SubWorkflowStepRunner.ts:1125`): no record
or a missing attempt starts a new attempt, a `COMPLETED` child settles from its runtime, and
anything else is continued. Three differences for a joined child:

- `SubWorkflowLauncher.startChild`'s resume branch (`:226`) reads the expected revision from the
  **root** run file, not the child manifest's `definitionRevision`, because the joined revision is
  the root's.
- The continued child rebuilds from the **current** wrapper and its recorded inputs, so follow-ups
  appended while it was stopped are part of the continue.
- A **legacy** record (§3.6) launches a new attempt.

**Contradiction:** the spec says "Resume/continue of a child rebuilds from the parent step at the
parent revision recorded in the launch record". That cannot be done and should not be. A run file
holds only its current definition, and older revisions exist only as
`DEFINITION_REVISION_COMMITTED` snapshots (`TimelineRecorder.commitDefinitionRevisionIfNewer`,
`:426`), which are committed lazily, before a revision's first output. A wrapper launch produces
no output in the parent, so the launch revision is often never committed. Rebuilding at that
revision would also drop the follow-ups the continue exists to run. What the launch record freezes
is the **inputs**. The recorded parent revision (`parentScope.definitionRevision`) stays the bound
for `$parent:` reads (§5.5); "unchanged since launch" is the wrapper body hash (§4.4).

### 7.2 Direct continue of a child (follow-ups)

`WorkflowInstance.executeContinuationAtAddress` (`:3216`) gains a third mode beside "top-level" and
"D6 with `subWorkflowOptions`": `childContinuation: { treeLease: RunTreeLease }`. The
`ChildRunDirectActionError` at `:3222–3223` and `assertNotDirectChildResume` (`:3566–3569`) then
refuse only a child continue with neither option, or of a self-contained child.

- **Instance.** A launcher-owned instance (`createLauncherOwnedInstance`, through
  `WorkflowInstanceRegistry.ts:236` in VS Code; the CLI's instance factory otherwise). Children
  emit no `WORKFLOW_ADDED`, and attention folds onto the root as today.
- **Refused while the root executes** (Q6 reversed). The root is executing when a resident root
  instance is in flight or a live foreign lock covers the root with the root's run file active.
  Running a child concurrently with its root would bypass the parallel-group checkout protections.
  The error is "The parent run is running; queue the step and it runs when the parent re-enters
  this step, or continue it after the parent stops".
- **Lock.** Today a child queue has no `workflowKey`/`runRef`, so `ensureRunnerLock`
  (`RunnerLockCoordinator.ts:147`) takes **no** lock unless the child is a tree member
  (`:149–153`, `:167–176`). A direct continue must never reach that branch. It runs under a
  `RunTreeLockHost`:
  - **Location (correction):** `src/core/orchestration/RunTreeLockHost.ts`, beside
    `RunnerLockCoordinator`, Node-only and `vscode`-free. A process-wide `RunTreeLockHosts` map
    (one host per root run) is handed to `SubWorkflowLauncher`'s host and to launcher-owned
    instances. VS Code's `WorkflowInstanceRegistry` and the CLI's `CliWorkflowInstanceFactory`
    (`src/cli/CliWorkflowInstanceFactory.ts:59`) each construct one. Not in
    `WorkflowInstanceRegistry` (`:183`), which the CLI does not use.
  - The first direct continue acquires the root lock with `runRef = root` and
    `executingChildren = [path]` (phase 2 note §4, "cross-process direct child continue"). The root
    run file stays idle, so the resolver never mistakes the root for executing.
  - Later direct continues in the same tree join that lease as members
    (`WorkflowLockManager.registerExecutingChild`, `:280–296`).
  - The host does the heartbeat and stop polling; it releases the lock when the last member leaves.
- **No settlement into the parent.** The parent step settled long ago. A direct continue records
  nothing in the parent's timeline or `_runtime`. The row reflects it through "+N follow-ups" and
  the child's own runtime.
- **Pending rewind inside a child** ("continue from step N" on a child step) stays refused (Q4).

**Q7 (lands with `RunTreeLockHost`, 16a).** Continuing, resuming or re-running the **root** while a
host lease is held is refused: "A sub-workflow of this run is running". The checks are
`RunLifecycleService.validateExplicitContinuationTarget` (`:764`) and
`RunContinuationService.validateContinuationTarget` (`:257`) (kept in step, orchestration
instructions),
both through `isTreeExecuting` (§7.3). Otherwise the root would have to take over a lease another
executor holds.

**Stop (lands with `RunTreeLockHost`, 16a).** A targeted stop request (`WorkflowStopRequest.target`)
naming a direct-continued child is routed by the host's stop polling to that member instance. An
untargeted request stops every member. In-process, a run-mode frame's Stop goes through
`findInstanceForRunAddress(address).stop()`, as phase 3 does for a D6 child. The dashboard's Stop
for such a child ships no later than its Continue (18b).

### 7.3 "Is the tree executing" checks count `executingChildren`

A direct-continued child runs under an idle root, so every check that looks only at the root's
run-file state or a resident root instance reads "not executing":

- **`WorkflowOrchestrator.isRunInFlight`** (`:4280–4302`) returns early on a self-owned lock
  (`isSelfOwnedLock`) and, for a foreign lock that `lockCovers` the root, reads the **root** run
  file's `executionState`, which is idle. Change: true when this process's `RunTreeLockHost` for
  that root has a member, or when a live foreign lock for the root has a non-empty
  `executingChildren` (for a child address, when one of them is the address or a descendant of it,
  or an ancestor of it). Its only caller today is `deleteChildRun` (`:4247`).
- **Undo's in-flight refusal** (`src/ui/UndoRedoCoordinator.ts:323–336`) calls
  `isRunInFlight(rootRunAddressOf(address))`, so it follows.
- **Status** (`GlobalWorkflowStatusService.ts:256–263`) drops a root whose run-file
  `executionState` is not active before it looks at the lock (`:320–330`), so `ctrlyoke status` and
  MCP `global_status` (`CliStatusCommand.ts:97–112` shares the service) never report a
  direct-continued child. Change: also admit a root whose live lock (not stale) lists
  `executingChildren`, reported with its own (idle) state and the active descendants nested, as
  the round 10 rule ("descendants are reported only under a root row that is itself reported")
  requires.
- One helper, `isTreeExecuting(stateRoot, root)`, answers all three plus Q7 and the Q6 refusal.
- Checks keyed on `lock.runRef` (deletion protection `getProtectedRunRefs`, bundle export) already
  see the root lock and need no change.

### 7.4 `finalStep` passes

- Each pass's child is built from the same `finalStep.workflow`, so a follow-up appended in pass
  N's child is part of pass N + 1, as the spec intends. **But this is not true today within one
  live parent execution:** `mergeDiskDefinition` adopts only steps and groups, and the executor
  reads the final step from the in-memory `workflowFile`. Step 15c makes the merge adopt the disk
  `finalStep` definition, and the probe tests cover a final-step wrapper. `writeQueueState`
  already keeps the disk's `finalStep` definition, so only the adoption is missing. Each pass's
  launch builds from the root file's `finalStep` anyway (§4.4).
- D6 for a pass uses `childRunsByPass[pass]` (unchanged).
- A new pass's launch takes a **new** launch record, whose `inherited` root can differ from pass
  N's, as for a sequential step launched later.
- **Q5 (proceeding as recommended, awaiting Nathan's confirmation):** a `finalStep` child's own MCP
  appends also persist into `finalStep.workflow`, so pass N + 1 starts with pass N's appended steps.
  Documented on `sub-workflow-steps.md` with the advice to put a self-extending child at a queue
  step.

### 7.5 Parallel members

A member launches from the definition its group preflight prepared
(`prepareParallelSubWorkflowMember`, `:954`). That preparation now produces the
`ChildDefinitionInputs` and the built definition together, from the root file's wrapper. A
follow-up into a member's child after the group started edits that member's wrapper body. That is
below a started step, so it is allowed, and the group's preflight copy is never re-read.

## 8. Surfaces

### 8.1 CLI

- **`append --run <ref> --child <sel>`** is the transaction plus a direct continue (§7.2).
  `append` always continues: its definition says "Append steps to one run and continue it"
  (`src/cli/CliRunCommandDefinitions.ts:219–245`) and it has no `--continue` flag.
- **`continue --run <ref> --child <sel>`** is the direct continue alone.
- **`step edit|remove|reorder … --child <sel>`** (`src/cli/StepCommandDefinitions.ts:53–112`, no
  `--child` today) gain the option and go through the transaction only, as they do for a
  top-level run (spec "The model" item 1: "appending, editing, removing or reordering steps in a
  child (dashboard, CLI, MCP)").
- The shared refusal at `src/cli.ts:995–999` (`options.child` on run, rerun, append and continue)
  stays for `rerun --child` (Re-run applies to top-level runs only) and for a self-contained child.
  Q12 is moot: `run --run` is already refused ("Use `ctrlyoke continue` to continue a run",
  `cli.ts:1000–1006`).
- Refusals: a running root (Q6), another process holding the tree (the exit code it uses for any
  executing run), an untrusted or legacy child.
- `--child` without `#attempt` resolves to the latest attempt (`resolveChildRunSelector`). A
  `finalStep` child still needs `final-<pass>`.
- JSON: the existing `append`/`continue`/`step` envelopes gain `child` (additive).
- Docs: `docs/cli/ctrlyoke.md`, `docs/cli/ci.md`.

### 8.2 MCP and `CTRLYOKE_WORKING_FILE`

- **`CTRLYOKE_WORKING_FILE` inside a joined child names its `run.json`** (from 17a). It is a
  released env var whose documented meaning is the run's workflow copy, so the docs change with it:
  - `docs/workflows/hooks.md:126` ("The run's working copy of the workflow"): for a step in a
    sub-workflow, the child's `run.json`, which holds execution state, not a workflow;
  - `docs/cli/ctrlyoke-mcp.md:11` ("The run's `workflow.ctrlyoke.json`"): the same;
  - `docs/cli/ctrlyoke.md:1128` (`history search --this-workflow`): unchanged meaning (it names the
    run the step belongs to).

  The setters take the queue's `workingFilePath` and follow automatically
  (`WorkflowExecutor.ts:4962`, `CliExecutionRunner.ts:745`, `CliMcpConfigGenerator.ts:387`,
  `OpenCodeInlineConfig.ts:361`, `EndConditionEvaluator.ts:1012`). The readers that must accept a
  `run.json` path: `mcp-server.ts` `resolveExecutionRoot` (`:1081`), `resolveCallingContext`
  (`:1101`), `requireRunAddress` (`:3066`), `resolveSelectedRun` (`:3099`), `readAttachedRun`
  (`:3297`, which reads the join instead of schema-checking a definition file), and
  `history search --this-workflow` (`HistoryInspectionCommands.ts:1674–1689`), whose three-level
  parser already rejects every child path today. Self-contained children keep naming their
  `workflow.ctrlyoke.json`.

- **Own execution.** Append, edit, remove and reorder from a joined child's own agent edit the
  root's wrapper through the transaction. That is the behaviour change in the model: dynamic
  extension inside a child is persisted in the parent run (Q5 for `finalStep`).
- **Descendants.** `append_step`, `edit_step`, `remove_step` and `reorder_steps` gain the optional
  `run: { workflowKey, runRef, child }` the read tools already take
  (`MCP_DESCENDANT_RUN_SCHEMA`, `src/utils/McpToolDefinitions.ts:520`, `:665`). It is allowed
  only for the attached run and its descendants, under the same path-prefix and lane rule as
  reads (`assertGroupMemberMayReadDescendant`). An ancestor or sibling is refused (Q9, accepted).
  This is additive.
- Responses carry `child`. Docs: `docs/reference/mcp-tools.md` (phase 6 rewrite; the new argument
  lands with 17c).

### 8.3 Dashboard

- **Run-mode frames become editable** (18a host, 18b webview). `applyReadOnly`
  (`InlineProjectionService.ts:1658`) stops forcing read-only for a joined run-mode frame. Its
  session is the join (§6.5). The step list then behaves like a finished top-level run:
  - executed steps are read-only;
  - pending steps can be edited, dragged and deleted;
  - **+ Add step**, insert, and the step editor's Save work for pending steps;
  - the properties panel stays read-only (Q3).

  The router's run-mode gate (`isInlineRunViewAllowedRequest`, `DashboardMessageRouter.ts:926`)
  admits the definition-mutation types for joined run-mode frames, minus the settings types.
  Self-contained frames (file children) stay read-only.

- **Follow-up composer.** Enabled in a joined run-mode frame. **Queue** sends `APPEND_STEP` with the
  frame's INLINE address; **Run** appends and continues the child (§7.2).
  - When the root executes (this or another process), **Run** is disabled with the existing tooltip
    for a running run and **Queue** stays enabled.
  - While the child itself runs in this process, **Queue** follows the top-level rules for a running
    run.
  - The phase 3 tooltip ("Follow-ups in a sub-workflow arrive in a later version…") is deleted.
- **Header.** **Continue** appears on a stopped or failed joined child, as for a top-level run (the
  same direct continue), and **Stop** on a direct-continued one; both ship in 18b. **Re-run**,
  **Resume** of the root, **Schedule** and **Save** stay hidden in run mode. **Edit in a new run**
  stays.
- **"The parent has continued past this step" note** (spec, Resolved questions). An
  `InlineProjectionBanners` banner on a run-mode frame, with the spec's text, shown when the frame's
  attempt is settled in its parent: the parent's timeline has a `SUB_WORKFLOW_SETTLED` for this
  `segment#attempt` (the row reader already streams these), or the attempt is not the one the
  parent step records. Never shown while the parent step still waits on this child.
- **Definition-mode frames under a started ancestor** (§6.3, last paragraph) become editable when
  their wrapper step has not started in its own level's child. `wrapperReadOnlyState` stays the
  rule for the level-1 wrapper of a definition-mode chain whose level 1 has not run.
- **Edit in a new run** (`WorkflowOrchestrator.editInlineInNewRun`, `:5871`) is unchanged. After a
  follow-up the viewed run's wrapper differs from an unstarted run's, so the reuse rule seeds a new
  run, which carries the follow-up.

### 8.4 New Run (Don't Start) and Re-run carry the change

Nothing new is needed. The follow-up is in the root run file's wrapper. `seedNewRun`
(`WorkingFileManager.ts:1581`) copies the definition and strips `_runtime` (the wrapper's
`childRun` record and the inline ids included), and Re-run seeds the same way. The spike test (16b)
asserts it end to end.

### 8.5 "+N follow-ups" on the summary row

For one child attempt, N is the number of queue steps in its current joined definition beyond the
step count its parent recorded when it last settled this attempt:

```
N = max(0, joined.steps.length − latestSettlement(segment#attempt).stepCount)
```

- `SubWorkflowOutput` gains `stepCount?: number` (additive, timeline schema 3), written by
  `recordSubWorkflowSettlement`. A settlement without it (older, or failed before launch) shows no
  note.
- Only queue steps count. The child's own final step is fixed.
- A follow-up counts whether or not it has since run: it is a change the parent did not use.
- For a `COMPLETED` child the count is exact: all `stepCount` steps ran, and §6.3 makes them
  immutable. For a failed or stopped child, removing an original pending step and appending one can
  under-count. That is acceptable for a hint; the steps list is exact.
- A later D6 re-entry that settles the attempt again records a new `stepCount`, so N resets.
- Data: `ChildRunRowData.followUps?: number` (additive), computed in `ChildRunRowReader`. UI:
  `ChildRunRowView` shows "+N follow-ups" beside the step count.
- `ctrlyoke status`, `history steps` and MCP `workflow_status` do not show it (Q10, accepted).

## 9. Persisted-format and protocol impact

| Store / contract                                       | Change                                                                                                                       | Bump?                                          |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Run file (4)                                           | inline `_runtime.stepId`/`_runtime.groupId` in run-file bodies (§2)                                                          | no (additive; no released inline bodies)       |
| Workflow schema                                        | optional `parallelGroupItem._runtime.groupId`, described as run-file only                                                    | no (additive; `npm run schema:update`)         |
| `run.json` (new)                                       | `PERSISTED_STORES.CHILD_RUN_STATE` v1, joined children only                                                                  | new store                                      |
| Child `workflow.ctrlyoke.json`                         | joined: derived copy until 17b, then not written; file children: unchanged until phase 5; phase 2–3 inline: read-only legacy | n/a (unreleased)                               |
| Timeline (3)                                           | `launchContext.definitionInputs`; `SUB_WORKFLOW_SETTLED.stepCount`                                                           | no (optional fields)                           |
| Definition anchors (1)                                 | a joined child's anchor holds `launchContextHash` and an empty definition                                                    | no                                             |
| Runner lock (2)                                        | a `RunTreeLockHost` holder names the root `runRef` with `executingChildren`; phase 2 already defined it                      | no                                             |
| Run bundle (2)                                         | `CHILD_STATE` entries                                                                                                        | no (older importers already drop children)     |
| CLI `append`/`continue`/`step … --child`; JSON `child` | accepted (previously a usage error or no option)                                                                             | additive                                       |
| MCP mutation tools                                     | optional `run`; responses carry `child`                                                                                      | additive                                       |
| `CTRLYOKE_WORKING_FILE`                                | names a joined child's `run.json`                                                                                            | documented meaning change (unreleased feature) |
| Webview protocol                                       | run-mode mutations admitted; `ChildRunRowData.followUps`; `INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING`                      | n/a                                            |

## 10. Risks and decided questions

**Questions** (decided by the round 14 Decision; Nathan may overrule)

- **Q1: where the launch record lives.** Accepted: the child manifest's
  `launchContext.definitionInputs`, protected by `launchContextHash` (strict, §3.4).
- **Q2: phases 2–3 inline child copies.** Accepted: read-only legacy display until phase 6; a D6
  re-entry starts a new attempt. File children are not legacy (§3.2).
- **Q3: a started child's root settings** (model, harness, vars, conditions). Accepted: refused in
  phase 4. Only steps and the final step change.
- **Q4: "continue from step N" inside a child.** Accepted: refused in phase 4. Rewinding the parent
  to before the wrapper still works and creates a new attempt.
- **Q5: dynamic extension in a `finalStep` child.** **Proceeding as recommended, awaiting Nathan's
  confirmation:** one definition, no exception for the child's own appends; documented (§7.4).
- **Q6: a direct child continue while the root runs.** **Reversed:** refused in phase 4 (§7.2).
- **Q7: continuing the root while a direct-continued child runs.** Refused; lands with
  `RunTreeLockHost` (16a).
- **Q8: the joined revision is the root's.** Accepted, with the child-local timeline revision so
  unrelated root edits commit no child snapshots (§5.5).
- **Q9: MCP mutations on descendants.** Accepted: the attached run and its descendants only, with
  the read rule's lane restriction.
- **Q10: "+N follow-ups" outside the dashboard.** Accepted: dashboard only in phase 4.
- **Q11: launch inheritance root.** **Proceeding as recommended, awaiting Nathan's confirmation:**
  `authoredWorkingRoot`, as its own step (18d).
- **Q12: `run --run <ref> --child`.** Moot: `run --run` is refused already (§8.1).

**Risks**

- **The reader fan-out is wide (~40 sites, §1.3), not deep.** The derived copy keeps it out of the
  spike. After 17b `run.json` has a new name, so a missed reader fails with `ENOENT` in `npm test`
  rather than reading the wrong thing. 17b's invariant is a grep: no production
  `runAddressFilePath` call with a value that can be a joined child address outside
  `ChildRunStore` and the self-contained reader.
- **Root write amplification.** Every child follow-up and every self-extending child's MCP append
  rewrites the root run file and moves its revision. Root viewers get an identity republish and
  run-mode frames re-resolve. That costs the same as an MCP append to a top-level run today.
  Child timelines no longer pay for it (§5.5).
- **Root revision conflicts during heavy dynamic extension.** A root flush is a runtime write
  (`max`), never a conflict. Only local root definition edits can be refused, and they are resynced.
- **A child's own runtime flush races a transaction.** The flush holds only `run.json`'s lock, and
  the transaction takes it third. The flush reads the root unlocked, but root writes are atomic
  renames, so it sees the old or the new definition, and the next flush converges.
- **Ids in memory vs. on disk** (§2.3). Safe because the fill is deterministic, diverging ids come
  with a revision bump, and launches build from disk. A test covers a local root edit racing a
  promotion transaction.
- **Inline descendants of file children stay self-contained until phase 5,** so their follow-ups
  stay refused (and own-execution appends stay copy-only) one phase longer than inline-chain ones.
- **Cross-process watchers outside the workspace** poll once a second
  (`PromptFileWatcher.startPollingIfNeeded`). A follow-up written by the CLI reaches a live VS Code
  child within that second.
- **Is the fallback needed?** Not on paper: the lock order (§6.1, no cycle) and guards on a joined
  view (§6.2) are settled, and rebuilt == launched holds by construction (§4.4). Round 16 still
  ends with the spec's gate: if the shadow equality test (15b) cannot pass without per-field
  special cases beyond §11's exclusions, or the stable-id transaction cannot keep a promoted
  child's runtime, stop and take the fallback.

## 11. Step breakdown

Each step is one session and leaves `npm test` green. Docs land with the step that changes what
users see. Scope is **inline children whose ancestors are all inline** throughout; file children
and their descendants keep the phase 2 layout and refusals (§3.2) and no step may change them.

**Round 15: spike, first half**

1. **15a. Stable inline ids** (behaviour-neutral: unedited bodies get the ids they have today).
   - New `src/core/InlineIdentity.ts`: `withInlineIdentities`, `readInlineIdentities`/
     `applyInlineIdentities`, `inlineIdAllocator`, `stripInlineIdentities`.
   - `InlineProjection.ts`: `projectInlineDefinition` reads `_runtime.groupId`;
     `toRunInlineDefinition`; `replaceInlineWrapper(…, { keepIdentities })`.
   - `PromptFileParser.ts`: `inlineForbiddenKeyIssues` `runFile` option,
     `StepValidationOptions.runFile`, set on the path-derived working-file text path;
     `PromptFileLoader.reloadFromWorkingFile` passes it.
   - The two anchored writers apply `withInlineIdentities` before `prepareRunFileForWrite`.
   - `InlineSubWorkflowMaterializer`: the launch applies the body's identities after normalization,
     so a child copy's step and group ids now equal the root body's (no more launch UUIDs).
   - RCS transforms and `promoteStepToParallelGroup` take an allocator/group id; the top-level
     callers pass today's UUIDs.
   - Schema: `parallelGroupItem._runtime.groupId`; `npm run schema:update`.
   - Tests: fill (all-missing → positional, partial → next unused, idempotent, nested
     namespaces); each exit in §2.2 strips ids; authored input with `_runtime.stepId` refused, a run
     file with exactly the two shapes accepted, a run file with `_runtime.sessionId` in a body
     refused; an outside edit of a nested id is `CHANGED_OUTSIDE`; a phase 3 run file without ids
     gets positional ids on its next write and its grandchild segment still resolves; launch group
     ids equal projection group ids.
   - Must not touch: the child layout (still self-contained), any child mutation path, the
     dashboard.
2. **15b. Builder, launch inputs, shadow `run.json`** (behaviour-neutral).
   - `src/core/ChildDefinitionBuilder.ts`: `buildChildDefinition`,
     `CHILD_DEFINITION_BUILDER_VERSION`, `joinChildRun`, `splitChildRun`.
   - `ChildRunLaunchContext.definitionInputs` (`SubWorkflowTypes.ts:203`); the launch
     (`SubWorkflowStepRunner.prepareSubWorkflowLaunch`, `PromptFileLoader` capture of
     `populateSettingsDefaults`' result, `promoteChildRun`) computes the inputs from the root it
     uses **today** (the backfilled one; Q11 is 18d) and builds through the builder, reading the
     wrapper from the root run file.
   - `PERSISTED_STORES.CHILD_RUN_STATE`; every joined child runtime write also writes `run.json`.
   - **Shadow equality, defined.** `assertChildJoinMatchesLegacy` runs after each scenario of the
     two integration suites, for every child whose launch context has `definitionInputs`. It
     compares `joinChildRun(buildChildDefinition(…), run.json, ·)` with the legacy file:
     the definition with each top-level step's `_runtime` reduced to `stepId` (as
     `extractRunDefinition` does), each step's `_runtime` matched by `stepId`, and the root
     `_runtime`. It excludes `definitionRevision` (the join carries the root's), `schemaVersion`,
     `_runtime.schemaVersion`, and the launch record's own `settingsDefaultedKeys`/`cliVarNames`
     only where the record holds them. It skips a child whose legacy `definitionRevision` is above
     1, which only its own execution's MCP mutations produce (they edit the copy until 15c; 15c
     removes the skip). Anything else that differs fails the test. Unit cases: §4.4.
   - Must not touch: any reader; production still reads only the legacy file.
3. **15c. `ChildRunStore` (read side) and the append transaction, parent idle and running.** It
   comes before the engine switch (15d) because, once the child's copy is derived from the join, a
   mutation that edits only the copy would be overwritten. So own-execution MCP mutations must
   commit to the root first.
   - `ChildRunStore` (`readJoined`, `readState`, `writeState`, `readRunFile`, `stamp`, root cache),
     the trust rule with `verifyLaunchContextAnchor(…, { requireHash: true })`.
   - `ChildDefinitionTransaction` with `transformAppend`, `transformJoinActiveGroup` and
     `transformEdit` extracted from RCS (the top-level statics call them too, with UUID
     allocators); the nested-path guard and `assertInlineIdsPreserved` (§6.3); in-process nudges.
   - MCP own-execution append and edit on a joined child (`OWN_EXECUTION_ACTIONS`, the two it
     allows today) route to the transaction.
   - The engine still owns the child's copy in this step. The transaction therefore also rewrites
     the copy's definition from the join (keeping its runtime, mirroring runtime changes such as a
     promotion's `activeParallelGroup` into `run.json`) and bumps the copy's own
     `definitionRevision`, as today's own-execution write does; the live child adopts it through
     its usual disk merge. **Interim revision check:** MCP still reads the copy (until 17a), so in
     this step the transaction checks the caller's revision against the copy's, under the child
     lock. From 15d the copy carries the joined (root) revision and the check is the root's.
   - `mergeDiskDefinition` adopts the disk `finalStep` definition (§7.4).
   - Tests: the probe pair extended to the transaction, with the parent idle and with it running
     (queue and final-step wrappers); a `parallelWithCurrent` promotion in a running child keeps
     the running step's id, runtime, `activeParallelGroup` and results; own-execution append and
     edit land in the root wrapper and in the live child; a concurrent child flush; lock order under
     contention; refusal of an executed-step change, a sibling change and a newer `run.json`.
   - Must not touch: the engine's child load path, CLI `--child`, direct continue, the dashboard.
4. **15d. The engine on the join, with a derived legacy copy.**
   - `WorkingFileManager` child mode (§5.3): a joined child loads from the join and writes
     `run.json` plus the derived `workflow.ctrlyoke.json` regenerated from the join (carrying the
     joined revision). The launch builds in memory (§4.3).
   - Engine readers only: `PromptQueue.restoreFromWorkingFile`, `WorkflowInstance.loadWorkingFile`/
     `executeContinuationAtAddress` (D6), `PromptFileLoader.reloadFromWorkingFile`, the child's
     `PromptFileWatcher` (root file + `run.json`), `reconcileResidentWithRunFile`.
   - Child timeline: `timelineRevision`/`definitionHash`, the child's `DefinitionRevisionContext`,
     snapshot only on a built-definition change (§5.5).
   - Legacy phase 2–3 inline children read-only (§3.6); self-contained children unchanged.
   - Tests: the integration suites unchanged; legacy fixture readable and read-only; tampered or
     unhashed launch context → untrusted; orphaned wrapper → notice; a root edit to an unrelated
     step commits no child snapshot; a child's first attempt resolves its definition in
     `RunOutputResolver`; own-execution mutations still work.
   - Must not touch: other readers (they read the derived copy), the mutation arm beyond 15c.

**Round 16: spike, second half, and the gate**

1. **16a. `RunTreeLockHost`, direct continue in the engine, tree-executing checks.**
   - `src/core/orchestration/RunTreeLockHost.ts` and the `RunTreeLockHosts` map, constructed by
     `WorkflowInstanceRegistry` and `CliWorkflowInstanceFactory`.
   - `executeContinuationAtAddress` `childContinuation`; Q6 refusal; Q7 refusal in both
     continuation validators; targeted Stop routed through the host.
   - `isTreeExecuting`; `isRunInFlight`, `UndoRedoCoordinator`'s refusal and
     `GlobalWorkflowStatusService` count `executingChildren` (§7.3).
   - Tests: host acquire/join/release; Q6 and Q7 refusals; Stop of one member and of the tree;
     `isRunInFlight` and undo refusal while a direct-continued child runs under an idle root;
     `ctrlyoke status` and `global_status` report it nested under the root.
   - Must not touch: the CLI surface, the dashboard.
2. **16b. CLI `continue --child` and `append --child`, end to end.**
   - `cli.ts` refusal narrowed (§8.1); `append --child` = transaction + direct continue;
     `continue --child`; JSON `child`.
   - Spike acceptance test (`cli-subworkflow.integration.test.ts`): append to a finished child,
     the append continues it and runs the step, and the parent's **New Run (Don't Start)** contains
     the step.
   - Docs: `docs/cli/ctrlyoke.md`, `docs/workflows/sub-workflow-steps.md` "Continuing a child run
     directly" (now describes what works: `continue --child`, `append --child`).
   - Must not touch: `step … --child` (17c), MCP descendant arguments, the dashboard.
3. **16c. Host-level undo of the append.**
   - `transformUndoRedo`; the orchestrator's run-mode inline arm of `syncStepsForUndoRedo` with a
     session queue built from the join; the transaction commits it.
   - Test (`subWorkflowHost.integration.test.ts`): after 16b's append, an `UNDO_REDO_SYNC` for the
     child's address removes the step from the root wrapper; undoing past an executed step is
     refused.
   - Must not touch: the router's run-mode gate and the webview (18a/18b).

   **Gate:** review rounds 15–16 against §10's fallback condition before starting round 17.

**Round 17: reader fan-out, the flip, the mutation arm**

1. **17a. Reader fan-out.** Every row of §1.3 not converted in 15c–15d reads through `ChildRunStore`:
   CLI (`history show/steps --child`, `run --json` levels, `--this-workflow`), MCP reads and the
   attached run, `CTRLYOKE_WORKING_FILE` → `run.json` for joined children, status and descendant
   scanners, the row reader's stamp, bundles (`CHILD_STATE`), the shown-child watch (root file),
   `ExternalExecutionResolver`, stale reclaim, `AddressedPriorContextResolver`,
   `RunLaunchContextReader`.
   - Tests: one synthetic tree per reader (`childRunTree.ts` writes `run.json` +
     `definitionInputs` with **no** derived copy), bundle round trip, an MCP server attached through
     a `run.json` path.
   - Docs: `docs/workflows/hooks.md`, `docs/cli/ctrlyoke-mcp.md` (§8.2).
   - Must not touch: the derived-copy writer (still on), mutation paths.
2. **17b. The flip.** Joined children stop writing the derived `workflow.ctrlyoke.json`;
   `assertChildJoinMatchesLegacy` is removed (its unit cases stay).
   - Invariant: the §10 grep.
   - Tests: the full suite with no derived copy; a joined child dir holds no
     `workflow.ctrlyoke.json`; a file child still does.
   - Must not touch: file children.
3. **17c. The full mutation arm.** Edit, remove, reorder and final-step edits through the
   transaction (transforms extracted, top-level statics call them). MCP edit, remove and reorder
   from the child's own execution, and the descendant `run` argument (§8.2). CLI
   `step edit|remove|reorder --child`.
   - Tests: each action on idle, running and paused children; reorder around a running parallel
     group in a child; descendant and lane refusals; CLI `step … --child`.
   - Docs: `docs/cli/ctrlyoke.md`.

**Round 18: dashboard, follow-ups, inheritance, cleanup**

1. **18a. Dashboard host.** Run-mode sessions from the join; `commitChildDefinition`;
   `applyReadOnly` lifted for joined run-mode frames and for definition-mode frames below a started
   ancestor; the router gate admits mutations; the dashboard undo arm; Continue and Stop requests
   for a run-mode frame routed to §7.2.
   - Tests: `InlineProjectionService` and router Mocha cases (stage, commit, refuse, re-resolve,
     undo against executed steps, Stop of a direct-continued child).
2. **18b. Webview.** Composer enabled (Queue/Run, the root-running and other-process rules), step
   editing in run mode, header **Continue** and **Stop** for a joined child (Stop no later than
   Continue), the "parent has continued past this step" banner.
   - Tests: Vitest for each.
   - Docs: `sub-workflow-steps.md` (follow-ups in a child, Q5's `finalStep` note),
     `docs/guide/dashboard.md`.
3. **18c. "+N follow-ups".** `SubWorkflowOutput.stepCount`, `ChildRunRowData.followUps`,
   `ChildRunRowView`; docs.
4. **18d. Q11 inheritance switch.** The launch layers `authoredWorkingRoot` instead of the
   backfilled parent root, and `settingsDefaults` come from the child's own
   `populateSettingsDefaults`. Its own step because it changes what a child runs with.
   - Tests: a resumed parent whose settings changed launches its new child with current settings
     while keeping its own frozen ones; launch, projection and Test run inherit the same root.
   - Docs: `sub-workflow-steps.md` (inheritance). `CHANGELOG.md`: folded into the sub-workflow
     **Added** entries (unreleased).
5. **18e. Cleanup.** `assertChildRunActionAllowed` narrowed to rewind, Re-run, settings and
   self-contained children; the phase 3 composer tooltip; `createChildRunDraft` for joined children
   and the shadow writes.
   - `CHANGELOG.md` **Added** entries rewritten for follow-ups in sub-workflows.
   - Invariant: no `workflow.ctrlyoke.json` is written for a joined child (file children keep
     theirs until phase 5, so the spec's "no child `workflow.ctrlyoke.json`" invariant waits for
     phase 5).

## 12. Proposed spec amendments

- **The model, item 1:** "a child's definition exists only in its parent run" → "…only in its
  **root** run's file: a nested child's definition is a wrapper nested inside its ancestors'
  wrappers (in phase 4, for inline chains; file children follow in phase 5)". Lock order: "root run
  file, then the child's `run.json`". Execution keys: "per-step runtime keyed by the step's stable
  inline id".
- **Layout and addressing:** the child block reads "`run.json`: child execution state: root
  runtime, `stepRuntime{id}` keyed by stable inline id, `finalStepRuntime`, child-local
  `timelineRevision`; launch record in `manifest.json` `launchContext.definitionInputs`". Segments:
  "deeper levels use the launching step's stable inline id (`p3`), persisted in the run file's
  inline body". Add: "Until phase 5 a file child, and every child below one, keeps the phase 2
  self-contained layout (its own `workflow.ctrlyoke.json`)".
- **New: stable inline ids.** Each inline step's id and group's id is persisted as
  `_runtime: { stepId }` and `_runtime: { groupId }` in the run file's inline bodies, anchored,
  run-file only, stripped by Save, Save As, Extract and `seedNewRun`; a new step gets the next
  unused id.
- **Execution: the joined view, Loading a child:** the launch record is in the child manifest's
  `launchContext.definitionInputs` (anchored by `launchContextHash`, which a joined child must
  have); `run.json` holds runtime only. Settings defaults overwrite their keys. A wrapper body hash
  and a builder version are recorded; a built-hash mismatch on an unchanged body is a warning.
- **Execution, Runtime files:** "so most stay unchanged" → "each switches from a child path to the
  run address (`ChildRunStore.readRunFile`); their logic is unchanged". A child's timeline commits a
  definition snapshot only when its built definition changes (child-local `timelineRevision`).
- **Execution, Resume/continue:** replace "rebuilds from the parent step at the parent revision
  recorded in the launch record" with "rebuilds from the parent step's current definition and the
  launch record's inputs (inherited parent root, host vars, settings defaults); the recorded parent
  revision bounds `$parent:` reads".
- **Execution, `finalStep`:** add "requires the live parent to adopt the disk `finalStep` definition
  on merge (phase 4 change)", and Q5's consequence for a self-extending `finalStep` child.
- **Locks:** the definition write never goes through the live parent; only execution joins the
  live tree. A direct child continue takes the root lock through `RunTreeLockHost` (core, shared
  with the CLI) and is refused while the root executes; continuing the root while one is held is
  refused. `isRunInFlight`, undo's in-flight refusal and status (`ctrlyoke status`,
  `global_status`) count a lock's `executingChildren`.
- **CLI and MCP:** `continue --child`, `append --child` (always continues) and
  `step edit|remove|reorder --child`; `rerun --child` stays refused. `CTRLYOKE_WORKING_FILE` inside
  a joined child names its `run.json`.
- **Phase 4 scope:** inline chains only; settings edits and "continue from step N" inside a child
  stay refused (`ChildRunDirectActionError`).
- **Dashboard, "+N follow-ups":** N = queue steps beyond the step count recorded in the parent's
  latest settlement of that attempt (`SubWorkflowOutput.stepCount`).
- **Resolved questions, the note:** shown on a run-mode frame whose attempt the parent has settled
  (or no longer records); never while the parent step still waits on it.
- **Phase 4 spike:** rounds 15–16 (stable ids first, a derived legacy copy kept until the gate);
  record that the fallback was not taken, if round 16's gate passes.
- **Inline launch inheritance** (if Q11 is confirmed): a child inherits the parent's authored root
  (`authoredWorkingRoot`), not its settings-backfilled one.
