# Sub-workflow child runs: phase 4 design (one definition)

**Status:** design note for rounds 14–16 of
`dev/backlog/SUB_WORKFLOW_CHILD_RUNS_REDESIGN_PLAN.md` (the spec). It covers "The model" item 1,
"Execution: the joined view", the remaining "Phase 4 spike" scope, the "+N follow-ups" note and
the child follow-ups the merged view (phase 3 note §2.4) left disabled. Symbols were checked
against `eb7b0e0dc`. **Decision** marks a choice the spec leaves open; **Contradiction** marks
something in the spec that the code makes wrong or unimplementable as written.

## 0. Summary

- A child stores only execution state: `children/<seg>/<n>/run.json` (runtime keyed by
  positional step id) plus its `manifest.json`/`events.jsonl`/`live-usage.json`. It has no
  `workflow.ctrlyoke.json`.
- **Every definition in a run tree lives in the root run file.** A level-1 child's definition
  is the root wrapper's `workflow`; a level-2 child's definition is a wrapper nested inside that,
  and so on. The immediate parent of a grandchild has no definition file of its own, so the
  spec's "parent run file" is always the **root** run file (§5.4).
- A child's definition is rebuilt on load by one pure function, `buildChildDefinition`, from the
  wrapper and a **launch record** of what the launch used (inherited parent root, host
  `--var`s, settings defaults, name). The launch itself calls the same function, so "rebuilt ==
  launched" holds by construction (§3).
- The launch record goes in the child manifest's `launchContext` (**Decision**, Q1), which a
  definition anchor already hash-protects. The spec puts it in `run.json`.
- One read seam, `ChildRunStore.readJoined(address)`, returns a `WorkingFile`-shaped joined view.
  The ~40 readers switch from a child path to an address (§4).
- One write seam, `ChildDefinitionTransaction`, takes the root descriptor lock, the root run-file
  lock and then the child's `run.json` lock. It joins, runs the existing top-level guards and
  transforms on the joined child, and commits a wrapper replacement into the root run file. Every
  child mutation goes through it: CLI, MCP, dashboard and undo (§5).
- The fallback the spec allows (keep the child's own definition copy and write changes back) is
  not needed. The rebuild is exact by construction, and the write half is already proven by the
  probe. Round 14's review keeps the gate (§9).

## 1. Where phase 4 starts

### 1.1 What a child's run file holds today, and who writes it

A launched child gets a self-contained `workflow.ctrlyoke.json`. It is built and written in this
order:

1. **Materialize** (`SubWorkflowStepRunner.prepareSubWorkflowLaunch`,
   `src/core/SubWorkflowStepRunner.ts:760`). This calls `materializeInlineSubWorkflow`
   (`src/utils/InlineSubWorkflowMaterializer.ts:133`) with three inputs: the parent queue's
   `getWorkflowFile()` (`PromptQueue.ts:1436`), the run-start vars (`getRunStartView(context).vars`)
   and the wrapper step. It normalizes the inline definition, runs `layerInlineRoot` (`:166`:
   inherited execution keys, `priorContext` in its run form, `maxSteps`, the parent's
   `trustedExternalRoots`, and `vars` = parent ⊕ inline ⊕ host) and sets `name` to the display
   name. A Test-run tree applies `isolateDescendantWorktree`.
2. **Load** (`WorkflowInstance.loadFromMemoryOrThrow`, `src/core/WorkflowInstance.ts:2337`). The
   host's `prepareParsedWorkflow` runs here. For the CLI that is `mergeCliVarsIntoWorkflow`
   (`src/cli/CliWorkflowInstanceFactory.ts:108`), which re-applies `--var` over the inline
   defaults. Then `withPositionalStepIds` (`src/core/StepIdentity.ts:180`) gives the steps
   `p1`, `p3.2`, and `isolateTestDescendant` (`:1980`) runs.
3. **Draft** (`PromptFileLoader.loadParsedPromptFile`, `src/core/orchestration/PromptFileLoader.ts:212`).
   `createChildRunDraft` (`WorkingFileManager.ts:1050`) writes the steps under
   `children/<seg>/.staging-<token>/`. `updateWorkingFileProperties(extractWorkflowProperties(…))`
   then copies the root properties and records `_runtime.cliVarNames`, and
   `populateSettingsDefaults` (`:675`) backfills harness, model, execution mode, agent, skills,
   `resumeSession`, `mcpServers`, `hooks`, both conditions, `priorContext`, `errorBehavior`,
   `additionalArgs` and `toolPermissions`, recording them in `_runtime.settingsDefaultedKeys`.
4. **Publish** (`WorkingFileManager.promoteChildRun`, `:1357`). `buildPromotedRunFile`, then
   `TimelineRecorder.initializeRunAt` (the manifest's `initialDefinition` snapshot and
   `launchContext`). The attempt is allocated under the segment lock by reading the **parent's**
   run file raw (`:1438`) and its timeline, and the staging dir is renamed onto
   `<attempt>` through `writeAnchoredRunDefinition` with `launchContextHash`.
5. **Runtime.** `WorkingFileManager.writeQueueState` (`:3376`) reads the file, merges disk steps,
   and writes the whole file back on every runtime flush. Other writers: `updateWorktreeRuntime`
   (`:3661`), `updateWorktreeNotice` (`:3698`), `updateWorkingFileProperties` (`:3755`),
   `restoreRejectedDefinition` (`:891`), `OutputHistoryManager.repairWorkingFileTokenTotals`
   (`:2174`), `WorkflowLockManager.stopInterruptedRunFile` (`:77`, raw `writeFileAtomic`, no
   anchor), `RunBundleChildImporter.importChild` (`:95`), and `RunContinuationService`'s private
   anchored writer (`:1816`) for a child's own-execution MCP mutations.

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
`src/core/InlineChainMaterializer.ts:48`). That function strips `_runtime.settingsDefaultedKeys`.
`withInlineChildSettingsDefaults` (`src/core/InlineChildSettingsDefaults.ts:18`) documents that
behaviour as the intended one ("the child still does not inherit the parent's
settings-backfilled keys").

The values usually agree, because they come from the same settings. They differ when settings
changed between the parent's load and the child's launch (for example a resumed parent), and the
provenance always differs. Phase 4 must record whichever one the launch uses (§3). **Decision
(Q11):** switch the launch to `authoredWorkingRoot` in step 14a, so preview, projection, Test run
and launch layer the same root, and the child's settings defaults come from its own launch
record.

### 1.3 Readers of a child's definition (inventory)

A **P4** row switches to `ChildRunStore` (§4); the "Needs" column notes what it reads. **Runtime**
means the row reads only `_runtime`, so a `run.json` read is enough. **Parent** means the row
reads a parent run file that can itself be a child.

#### Engine

| Consumer                                                                                                                         | Reads                                                      | Needs                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `WorkingFileManager.readVerifiedWorkingFile`/`readWorkingFile` (`:822-877`)                                                      | whole file, anchor-verified, `restoreTrustedRunDefinition` | P4: child queue reads the join; verification moves to the root file and the launch record             |
| `WorkingFileManager.writeQueueState` (`:3376`), `resyncQueueFromDisk` (`:3361`)                                                  | read-merge-write of the whole file                         | P4: child mode reads the join and writes `run.json` only (§4.3)                                       |
| `updateWorktreeRuntime`/`updateWorktreeNotice` (`:3661`/`:3698`)                                                                 | `_runtime`                                                 | P4 runtime: `run.json`                                                                                |
| `updateWorkingFileProperties` (`:3755`)                                                                                          | root properties + `_runtime`                               | P4: a child's properties are written once, at launch, into the launch record; afterwards refused (Q3) |
| `promoteChildRun` (`:1357`, parent read `:1438`)                                                                                 | **parent** `_runtime.childRun`/`childRunsByPass`           | P4 parent: a child parent's records come from its `run.json` (`stepRuntime`)                          |
| `readCurrentDefinitionHead` (`:1180`)                                                                                            | staged draft                                               | P4: there is no child draft file; the launch builds in memory (§3.3)                                  |
| `PromptQueue.restoreFromWorkingFile` (`PromptQueue.ts:485`)                                                                      | whole file                                                 | P4: via the join (it already takes the address from `parseRunAddressFromWorkingFile`)                 |
| `PromptQueue.mergeDiskStepsWhileLocked`/`reconcileAndCloseParallelGroup`/`mergeStepsFromDisk` (`:1278`/`:1301`/`:2217`)          | definition, revision, `activeParallelGroup`                | P4: via the join                                                                                      |
| `PromptQueue.claimStepById` → `RunContinuationService.claimStepAtRun` (`:1828` → RCS `:891`)                                     | definition + runtime                                       | P4: claim on the join, write `run.json` (claim is runtime-only)                                       |
| `WorkflowInstance.executeContinuationAtAddress` → `loadWorkingFile` → `restoreWorkflowFromWorkingFile` (`:3216`/`:2497`/`:2449`) | whole file                                                 | P4: via the join                                                                                      |
| `WorkflowInstance.setupPromptFileWatcher` callback (`:7430`)                                                                     | steps of the watched file                                  | P4: watch the root run file **and** `run.json`; read the join (§4.4)                                  |
| `WorkflowInstance.initializeNewWorkflow` (`:7905`)                                                                               | staged draft                                               | P4: replaced by the in-memory build                                                                   |
| `SubWorkflowStepRunner.resolveRecordedChildRun` (`:1125`)                                                                        | `_runtime.executionState`                                  | P4 runtime                                                                                            |
| `WorkingFileManager.readWorkingFileFromDisk` (`:344`) via `normalizeParsedWorkingFile`                                           | whole file, `assertWritableSchema(WORKFLOW_DEFINITION)`    | callers converted; never handed a `run.json`                                                          |
| `RunDefinitionAnchor.verifyRunDefinitionFile` (`:677`), `anchorUnrecordedHistory` child walk (`:602`)                            | child definition hash                                      | P4: no child definition to anchor; the walk anchors a legacy child file only (§2.5)                   |
| `RunDefinitionAnchor.verifyLaunchContextAnchor` (`:313`)                                                                         | anchor `launchContextHash`                                 | unchanged, and now also guards the launch record                                                      |
| `WorkflowLockManager.stopInterruptedRunFile` (`:77`, walk `:444`)                                                                | `_runtime`, step `_runtime`                                | P4 runtime: settle `run.json`                                                                         |

#### Orchestration

| Consumer                                                                                                                                                                            | Reads                                                                        | Needs                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `RunContinuationService.readRun` (`:1415`) and every static on a child address (`:257`, `:416`, `:624`, `:891`, `:1322`)                                                            | definition, revision, `_runtime`                                             | P4: child arm through `ChildDefinitionTransaction` (§5)                                                               |
| `PromptFileLoader.reloadFromWorkingFile` (`:377`)                                                                                                                                   | definition, root properties, `importedFrom`                                  | P4: via the join                                                                                                      |
| `SubWorkflowLauncher.readCompletedChild` → `withRecordedRun` (`:167` → `:709`), `withRecordedChildRun` (`:691`)                                                                     | `_runtime.worktree`, step `_runtime` harness/model                           | P4 runtime                                                                                                            |
| `SubWorkflowLauncher.startChild` resume branch (`:244`)                                                                                                                             | manifest revision, then `executeContinuationAtAddress`                       | P4: compares the **root** revision (§7)                                                                               |
| `ChildRunRowReader.readAttempt` (`:286`), `read` (`:146`, parent)                                                                                                                   | name, step count, `[currentIndex].name`, terminal statuses; file mtime stamp | P4: via the join; stamp = root file stamp + `run.json` stamp; "+N follow-ups" (§8.5)                                  |
| `RunViewPublisher.publishChildRows` (`:356`), `readAddressedRunView` (`:1003`), `readHistoryCacheStamp` (`:1085`)                                                                   | whole file sent to the webview; integrity via `inspectDefinitionIntegrity`   | P4: via the join; integrity is the root's (§4.5)                                                                      |
| `OutputHistoryManager.loadHistory` (`:1301`), `getRunSummaryAtAddress` → `readRunFileSummaryFields` (`:1641` → `:1674`), `repairWorkingFileTokenTotals` (`:2174`)                   | `_runtime` worktree/stopReason; root and step harness/model; token totals    | P4: via the join (summary needs root harness/model); repair writes `run.json`                                         |
| `InlineChildRunResolver.resolve`/`inlineAddressOf` (`:41`, `:173`)                                                                                                                  | **parent** step records; leaf existence                                      | P4 parent; leaf existence = `run.json` exists                                                                         |
| `InlineProjectionService.loadRunSession` (`:1183`), `reresolveClient` (`:1553`) via the `readRunFile` port (`WorkflowOrchestrator.ts:586`)                                          | child steps/groups/finalStep                                                 | P4: via the join; run-mode sessions become editable (§8.3)                                                            |
| `StepChildRunLister.recordedAttempt` (`:105`)                                                                                                                                       | **parent** records                                                           | P4 parent                                                                                                             |
| `ActiveDescendantScanner.scanDescendants` (`:55`) → `GlobalWorkflowStatusService` (`:328-374`), retention (`OutputHistoryManager.ts:1805`), trash (`HistoryTrashRepository.ts:119`) | `_runtime`, `steps.length`, parent step name                                 | P4: runtime from `run.json`; step count and names via the join, read only for rows that are reported (cached root)    |
| `ExternalRunWatchCoordinator.setupExternalRunWatching` (`:405`), `watchChildRows` (`:267`)                                                                                          | `steps.length`; watchers on every child `workflow.ctrlyoke.json`             | P4: watch `run.json` plus the root run file                                                                           |
| `ExternalExecutionResolver.resolve` (`:104`; `isWorkingFile` `:283` requires `startedAt` and `steps`)                                                                               | `_runtime.executionState`                                                    | P4: read `run.json` for a child address (the shape check would reject it)                                             |
| `WorkflowLineageRepository.isReferencedAsPriorContext` (`:1195`, walk `:1229`)                                                                                                      | child `priorContext` (root and steps)                                        | P4: child definitions live in the root file, which this already scans; the child walk goes (only legacy files remain) |
| `RunBundleExporter.writeChildRuns` (`:667`) / `RunBundleChildImporter.importChild` (`:95`)                                                                                          | whole child file                                                             | P4: export and import `run.json` (§2.6)                                                                               |
| `RunLaunchContextReader.readVerifiedLaunchContext` (`:91`)                                                                                                                          | anchor next to the run file                                                  | P4: locates the anchor by address, not by `dirname(manifest)/workflow.ctrlyoke.json`                                  |

#### CLI, MCP and dashboard host

| Consumer                                                                                                                                                          | Reads                                                                         | Needs                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `HistoryInspectionCommands.readRunWorkingDefinition` (`:2311`) for `history show`/`steps --child` (`:588`, `:1300`)                                               | step names/prompts/runtime, finalStep                                         | P4: via the join                                                                                         |
| `CliSubWorkflowLevels.resolveCliSubWorkflowLevels` (`:22`, `run --json`)                                                                                          | steps, finalStep, `_runtime.finalStep`                                        | P4: via the join (records only, so `run.json`)                                                           |
| `mcp-server.ts` `resolveExecutionRoot` (`:1081`), `resolveCallingContext` (`:1101`), `requireRunAddress`/`resolveRun`/`readAttachedRun` (`:3066`/`:3254`/`:3297`) | `CTRLYOKE_WORKING_FILE`; whole file with a `WORKFLOW_DEFINITION` schema check | P4: the env var names `run.json`; `parseRunAddressFromWorkingFile` accepts it; reads go through the join |
| `mcp-server.ts` `assertGroupMemberMayReadDescendant` (`:3234`), `readLiveChildRun` (`:1575`), `handleWorkflowStatus` (`:1715`), `handleReadOutput` (`:2753`)      | attached/selected run's steps and runtime                                     | P4: via the join                                                                                         |
| `mcp-server.ts` `handleAppendStep`/`handleStepEdit`/`handleStepRemove`/`handleStepsReorder` (`:2049`/`:2324`/`:2473`/`:2506`)                                     | root `harness`, whole file for `materializeAppendStep`                        | P4: via the join, then the child arm (§5)                                                                |
| `UndoRedoCoordinator.resolveUndoExecutionWorkspace` (`:467`)                                                                                                      | `_runtime.worktree` up the chain                                              | P4 runtime                                                                                               |
| `PromptEditorSupportService.buildPriorContextContent` (`:1583`)                                                                                                   | shown child's steps                                                           | P4: via the join                                                                                         |
| `WorkflowOrchestrator.isRunInFlight` (`:4280`)                                                                                                                    | `_runtime.executionState`                                                     | unchanged (callers pass the root)                                                                        |

The search worker, `RunOutputResolver`, usage folding, the deep scanner, `ChildRunDeleter` and the
shown-child watch read only manifests and timelines, so they need no change. The one exception is
the shown-child watch's file list (`ExternalRunWatchCoordinator.ts:231-263`), which gains the
root run file so that follow-ups written by another process re-publish the view.

## 2. `run.json`

### 2.1 Shape

```ts
// src/types/SubWorkflowTypes.ts
/** `children/<seg>/<attempt>/run.json`: a child run's execution state, never its definition. */
export interface ChildRunState {
  /** `PERSISTED_STORES.CHILD_RUN_STATE`; stamped and guarded on every write. */
  schemaVersion: number;
  /** `WorkingFile.startedAt` of the joined view. */
  startedAt: number;
  /** The root run's `definitionRevision` this state was last joined against (diagnostic). */
  joinedRevision: number;
  /**
   * The root `_runtime` a self-contained child file holds today, minus the fields the
   * launch record now owns (`settingsDefaultedKeys`, `cliVarNames`) and `schemaVersion`.
   */
  runtime: Omit<
    WorkingFileRuntime,
    "schemaVersion" | "settingsDefaultedKeys" | "cliVarNames"
  >;
  /**
   * Each queue step's `_runtime`, keyed by its positional id (`p1`, `p3.2`). A step whose
   * runtime is only its `stepId` has no entry.
   */
  stepRuntime: Record<
    string,
    PromptRuntimeMetadata | SubWorkflowRuntimeMetadata
  >;
  /** The `finalStep`'s own `_runtime` (e.g. its `childRunsByPass`), when it has one. */
  finalStepRuntime?: PromptRuntimeMetadata | SubWorkflowRuntimeMetadata;
}
```

- **Keys are positional ids.** Inside a child every step id is positional already. A launch
  assigns `withPositionalStepIds`, and an inline definition cannot carry `_runtime`
  (`inlineForbiddenKeyIssues`). Today the only exception is a step appended into a child copy,
  which `ensureStepIds` (`StepIdentity.ts:100`) gives a UUID. Phase 4 rebuilds every child
  definition through `projectInlineDefinition`, so an appended step gets the next positional id
  too, and grandchild segments (already positional, phase 2 note §3) keep matching.
- **What makes a positional key safe.** Runtime with content beyond its id lives only on steps
  that have started (`hasStarted`, `StepStatusDerivation.ts:248`), on skipped steps (which set
  `completedAt`), or on the cancelled/failed head that a continue re-runs. Every one of these
  is protected by `assertStartedStepPositionsPreserved` (`StepIdentity.ts:46`) or by
  `immutablePrefixLength` (RCS `:1797`). The transaction adds one explicit check,
  `assertRuntimeKeysStable` (§5.3): after a change, every `stepRuntime` key that carries content
  still names a step with the same authored definition. Anything else is refused. That way a
  shifted pending step can never inherit another step's runtime.
- **The joined `definitionRevision` is the root run file's.** It is coarse: a root edit to an
  unrelated pending step also moves it. It is safe because every child mutation is checked
  against it and every child flush adopts `max(root, memory)` (§4.3). `joinedRevision` only
  records which root revision the runtime was last flushed against; nothing guards on it.
- `results` and the other in-memory `QueueState` fields stay in memory, as for a top-level run.

### 2.2 No `workflow.ctrlyoke.json` in a child (**Decision**)

A child directory holds `run.json`, `manifest.json`, `events.jsonl`, `live-usage.json` and
`children/`. Keeping a runtime-only file under the old name would let every unconverted reader
silently read a workflow with no steps (`ExternalExecutionResolver.isWorkingFile` would call it
unreadable, while `readWorkingFileFromDisk` would accept it). A new name makes every unconverted
reader fail loudly with `ENOENT`, which the conversion in §4 can be checked against.

`WorkflowPaths` gains `CHILD_RUN_STATE_FILE_NAME = "run.json"` and `childRunStatePath(root,
address)`. For a child address, `runAddressFilePath` keeps returning the legacy path, and only
`ChildRunStore` and the legacy reader call it (§2.5). `parseRunAddressFromWorkingFile`
(`WorkflowPaths.ts:932`) also accepts a `run.json` path, so the MCP attached-run env var can name
it.

### 2.3 The launch record

The launch record goes in the child manifest's `launchContext` (`ChildRunLaunchContext`,
`SubWorkflowTypes.ts:203`) as one new optional field. **Decision (Q1)**: the spec puts it in
`run.json`.

```ts
export interface ChildRunLaunchContext {
  // …existing fields; parentScope.definitionRevision is already the parent revision at launch
  /** What the launch built the child's definition from, besides the wrapper (§3). */
  readonly definitionInputs?: ChildDefinitionInputs;
}
export interface ChildDefinitionInputs {
  /** This record's own format, so a later build reads older records. */
  readonly version: 1;
  /** The parent root as `layerInlineRoot` saw it: its inheritable keys and `vars` only. */
  readonly inherited: InheritedParentRoot;
  /** The host's variable overrides (the CLI's `--var`), re-applied after layering. */
  readonly hostVars: Readonly<Record<string, string>>;
  /** Values `populateSettingsDefaults` filled in; applied only where the built root is undefined. */
  readonly settingsDefaults: Readonly<Record<string, unknown>>;
  /** The dispatch-substituted display name (it depends on vars and the step's position). */
  readonly displayName: string;
  /** sha256 of the definition the launch built, for the rebuild check (§3.4). */
  readonly builtDefinitionHash: string;
}
```

Why the manifest:

- **It is already trusted.** The anchor's `launchContextHash` (`RunDefinitionAnchor.ts:89`) is
  checked by `readVerifiedLaunchContext`, and `promoteChildRun` already records it. The record
  sets security-relevant values (`toolPermissions` from settings, inherited
  `trustedExternalRoots`). Today the child's anchored definition protects those; the manifest
  hash keeps that protection, with no new anchor field and no new verifier. In `run.json` the
  record would need a new hash in the anchor and a second verification path.
- **It is written once and never changes,** like the rest of `launchContext`. `run.json` is
  rewritten on every flush, and each writer would have to carry the record forward.
- **Resume already reads it.** `SubWorkflowLauncher.launch` (`:186`) reads the recorded context
  to keep the ancestor chain.

The one cost: `TimelineRecorder` carries `launchContext` on every manifest rewrite, so it grows
by a few hundred bytes. It is additive under timeline schema 3.

**Trust rule (**Decision**).** A child whose launch context is missing, unverifiable or has no
`definitionInputs` is never rebuilt for execution. `ChildRunStore.readJoined` returns it with
`trusted: false`. It can be displayed if a legacy copy exists (§2.5); otherwise it shows as
"definition unavailable". Continue and mutation refuse it. Without this rule, a sandboxed agent
could forge a `children/x/1/` directory, or edit one, to choose its own settings defaults.

### 2.4 Schema and versioning

- New store `PERSISTED_STORES.CHILD_RUN_STATE` (`"child-run-state"`), `CURRENT_SCHEMA_VERSIONS`
  1, plus a `STORE_LABELS` entry (`src/utils/PersistedSchemaGuard.ts:25-82`). `ChildRunStore`
  writes through `assertWritableSchema`. A newer `run.json` can be displayed through the join,
  but it can't be continued or mutated, and the transaction refuses it before taking any lock.
- The run file (schema 4) gains nothing. A root run's wrapper body is ordinary definition.
- The timeline (schema 3) gains `launchContext.definitionInputs` and
  `SubWorkflowOutput.stepCount` (§8.5). Both are optional.
- Sub-workflows are unreleased, so `run.json` is a new format, not a migration. From the first
  release that ships it, it follows "Persisted state" in `CLAUDE.md`.
- `docs/reference/run-files.md` (generated) gains a `run.json` section in phase 6.

### 2.5 Child runs written by phases 2–3 (development data)

A child directory with `workflow.ctrlyoke.json` and no `run.json` is **legacy** (**Decision**,
Q2). `ChildRunStore.readJoined` returns its file as-is, tagged `legacy: true`, through the
existing anchored read, and every reader displays it unchanged. Continue (D6 included),
mutation, undo and "+N follow-ups" treat it as read-only. D6 finds a legacy record and launches a
new attempt instead (`resolveRecordedChildRun` already does this for an unreadable record).

It can't be migrated. A child copy may legitimately differ from its parent wrapper, because MCP
own-execution appends edited only the copy (§1.1). The legacy branch is deleted in phase 6,
together with the legacy-only `anchorUnrecordedHistory` child walk.

### 2.6 Bundles

Export writes `run.json` (as `RUN_BUNDLE_FILES.CHILD_STATE`, new) and the manifest with
`definitionInputs`. Import recreates the tree and anchors each child's launch context
(`publishAnchoredRun` with a child path, as today). An exported legacy child is exported as it
is, and imported read-only. The bundle format (2) gains an entry type that older importers
ignore. That is acceptable: an older importer already drops children.

## 3. Rebuilding the definition on load

### 3.1 The one builder

```ts
// src/core/ChildDefinitionBuilder.ts (pure, Node-free, shared by host and webview preview)
export function buildChildDefinition(
  wrapper: SubWorkflowStep, // inline: `workflow` is the authored definition
  inputs: ChildDefinitionInputs,
  options: { testIsolation?: boolean }
): PromptFile;
```

It runs exactly the launch pipeline of §1.1, in the same order, with no other inputs:

1. `normalizeInlineWorkflowDefinition(wrapper.workflow)`.
2. `layerInlineRoot(inputs.inherited, normalized, inputs.hostVars)`. The host vars go into the
   same parameter the materializer and the preview already use, so `mergeCliVarsIntoWorkflow`
   no longer runs on a child.
3. `name = inputs.displayName`.
4. `withPositionalStepIds`, then `isolateDescendantWorktree` when `testIsolation` is set.
5. `normalizeParallelGroupTopology` and `stripViewOnlyWorkflowStepFields`, as `writeNewDraft`
   does.
6. Each `settingsDefaults[key]` is applied only where the root still has the key undefined.
   `_runtime.settingsDefaultedKeys` is set to those keys, and `cliVarNames` to the keys of
   `hostVars`.

`settingsDefaults` is computed once at launch by `PromptFileLoader.populateSettingsDefaults` over
the result of steps 1–5, then recorded. `toolPermissions` sub-field merging is already folded into
the recorded value, because `populateSettingsDefaults` spreads the authored object first.

### 3.2 Walking a path

```ts
// src/core/orchestration/ChildRunStore.ts
rebuildChain(rootFile: WorkingFile, address: ChildRunAddress, contexts: ChildRunLaunchContext[]):
  { definitions: PromptFile[] }  // one per level, outermost first
```

- Level 1: find the wrapper in the root run file by the 12-hex segment
  (`resolveChildSegmentStep`, `src/utils/ChildRunSelector.ts:82`), or `final-<n>` → `finalStep`. Build it with level 1's inputs.
- Level _k_: find the wrapper in level _k − 1_'s **built** definition by positional id, or
  `final-<n>`. Build it with level _k_'s inputs.
- A missing or non-inline wrapper at any level makes the child **orphaned** (the root was
  re-seeded or its wrapper deleted). It is then read-only, its definition is the manifest's
  `initialDefinition` and the notice is `INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING` (new).
  This can't happen through ctrlyoke's own guards, because a started wrapper can't be removed. It
  covers tampering and old data.
- Positional ids below level 1 stay valid. The wrapper that launched a grandchild has started, so
  the transaction never moves it (§5.3), and the grandchild's segment keeps naming it.

### 3.3 The launch builds in memory

The launch computes the inputs, calls `buildChildDefinition`, and loads the result straight into
the child's `PromptQueue`. No draft file is written. `createChildRunDraft` and the staging
working file are replaced by a staging `run.json` (the initial runtime) plus the manifest, which
are renamed onto the attempt exactly as today (`promoteChildRun`'s retry loop is unchanged). The
publish anchors only the launch context. Anchors keep format 1: a child anchor records
`launchContextHash` and the definition of an empty run (`{}`); `verifyRunDefinitionFile` is never
called on a child again.

### 3.4 Proof obligations (rebuilt == launched)

1. **Purity.** `buildChildDefinition` reads only its arguments. No settings, clock, environment
   or disk. It is enforced by putting it in a Node-free module with no `ConfigurationUtils`
   import. The source-graph guard that keeps `src/utils/` Node-free already checks this kind of
   import boundary; add the module to it.
2. **One pipeline.** The launch and every load call the same function. The launch's own
   `PromptQueue` load takes its definition from it, so there is no second path that can drift.
3. **Same wrapper.** At launch the wrapper is the parent's step as dispatched. A later rebuild
   reads the current wrapper, which differs only by follow-ups below the executed steps (§5.3).
4. **Checked, not assumed.** `builtDefinitionHash` is the anchor hash (private `hashRunDefinition`, `RunDefinitionAnchor.ts:267`, exported for this) of the launch's
   build. On load, when the wrapper body is unchanged since launch, the rebuilt hash must match.
   "Unchanged since launch" means the root revision equals `parentScope.definitionRevision`, or
   the wrapper's authored body hashes the same. A mismatch is logged once per run with both
   hashes, and the child is treated as `trusted: false`. This is the regression alarm for a
   future change to one pipeline stage.

**Tests.**

- _Shadow equality (round 14a)._ For one round, a launch writes both the legacy self-contained
  file and `run.json` + `definitionInputs`. A test helper, `assertChildJoinMatchesLegacy`
  (`src/test/helpers/childRunTree.ts`), walks every child after each scenario in
  `subWorkflowHost.integration.test.ts` and `cli-subworkflow.integration.test.ts`, and asserts
  that `readJoined` deep-equals the legacy file: `extractRunDefinition` plus `_runtime`.
- _Unit cases:_
  - single-step shorthand;
  - multi-step with parallel groups;
  - final-step-only;
  - `vars` from parent, inline and `--var`;
  - a parent `toolPermissions` with a partial object;
  - `trustedExternalRoots: null`;
  - `priorContext` in run form vs. step form;
  - a test-isolated tree;
  - depth 3 with a `final-<n>` level in the middle;
  - an explicit `harness` in the inline root beating an inherited one;
  - a settings default that must not override an inherited value.
- _Settings change between launch and resume:_ the rebuilt definition keeps the launch values.

## 4. The join-on-read helper

### 4.1 API and location

`src/core/orchestration/ChildRunStore.ts` is Node-only and `vscode`-free, because the CLI and MCP
import it. Its pure halves (`joinChildRun`, `splitChildRun`, `buildChildDefinition`) live in
`src/core/ChildDefinitionBuilder.ts`.

```ts
export interface JoinedChildRun {
  workingFile: WorkingFile; // definition + `_runtime` per step + root `_runtime`
  rootRevision: number;
  launch?: ChildRunLaunchContext;
  trusted: boolean; // launch context verified, inputs present, hash check passed
  legacy?: true; // phases 2–3 self-contained file (§2.5)
  orphaned?: true; // wrapper missing (§3.2)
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
  /** A run file of either kind: the plain read for a root, the join for a child. */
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

- **The root run file is read through the existing verified read** (`readVerifiedWorkingFile`),
  so a tampered root makes every child under it untrusted. Each level's launch context comes
  through `readVerifiedLaunchContext`.
- **Cache.** The parsed root definition and each level's built definition are cached by the root
  file's stamp (mtime + size, taken before the read, as `RunSummaryCache` requires). The
  manifests are cached by theirs. A parent view with 50 child rows then parses the root file
  once.
- **`readRunFile(address)`** is what most readers call. They currently take
  `readWorkingFileFromDisk(runAddressFilePath(root, address))`, so the conversion is one call per
  site. The spec says most readers "stay unchanged" (**Contradiction**). They do keep their logic,
  but each one has to stop building a path.

### 4.2 Which readers switch, and which need more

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
  reads the parent's step records. For a child parent those come from the parent's `run.json`,
  using `stepRuntime[positional id]`, or `finalStepRuntime.childRunsByPass`. One helper,
  `readParentStepRecords(stateRoot, parent: RunAddress)`, replaces three hand-written reads.
- **More than a read:**
  - `WorkingFileManager` in child mode (§4.3);
  - the watcher (§4.4);
  - `RunContinuationService` and every mutation (§5);
  - bundles (§2.6);
  - the MCP attached run (§8.2);
  - integrity display (§4.5);
  - `anchorUnrecordedHistory` (legacy only).

### 4.3 `WorkingFileManager` in child mode

A child queue's `WorkingFileManager` is constructed with `childAddress` and **never writes a
definition**:

- `readWorkingFile` → `ChildRunStore.readJoined`. A `trusted: false` result fails the load, with
  the reason in the error.
- `writeQueueState({ skipMerge })` reads the join, merges the disk steps (the definition comes
  from the root, the runtime from memory), sets `definitionRevision = max(root, memory)`, and
  writes `splitChildRun(...)` with `ChildRunStore.writeState`, under the `run.json` lock only.
  The root file is read without its lock: it is replaced atomically, so a read sees one whole
  version.
- A **definition mutation** on a child queue has a `definitionBase`. `persistDefinitionMutation`
  sends it to `ChildDefinitionTransaction.commitFromQueue(address, base, steps, groups,
finalStep)` (§5) instead of `writeQueueState`. The rejection-and-resync rule
  (`WorkingFileManager.ts:3394-3411`) applies unchanged to the root revision.
- `updateWorkingFileProperties` on a child is allowed only during launch, which records the
  launch inputs. Afterwards it throws `ChildRunDirectActionError("edit settings")` (Q3).
- The queue's `workingFilePath` for a child is the `run.json` path. That is what the
  `CTRLYOKE_WORKING_FILE` env var and the stop/lease plumbing see.

### 4.4 Live adoption

| Who must see a child follow-up       | How                                                                                                                                                                                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The root's live queue (any process)  | Its next runtime flush merges disk steps (the probe), with one change: `mergeDiskDefinition` (`PromptQueue.ts:3042`) also adopts the disk **`finalStep` definition**, keeping memory's `_runtime`. Today it adopts only `steps`/`parallelGroups` (see §7.3) |
| A live child queue (this process)    | The transaction calls `WorkflowInstanceRegistry.findInstanceForRunAddress(child)?.mergeStepsFromDisk()` after it commits                                                                                                                                    |
| A live child queue (another process) | The child's `PromptFileWatcher` watches the root run file as well as its `run.json` (outside the workspace it polls once a second, `PromptFileWatcher.ts:128`). It reloads while ACTIVE, as today                                                           |
| A resident idle child or root cache  | `reconcileResidentWithRunFile` covers a child address. A non-executing resident child is only a cache of the join (core instructions, "a resident that is not executing is only a cache")                                                                   |
| Viewers                              | The root's `publishRunRevisionsToViewers` + `invalidateRunViews`, plus `refreshInlineProjections`, which re-resolves run-mode frames. Cross-process: the shown-child watch includes the root run file                                                       |

### 4.5 Integrity display

`inspectDefinitionIntegrity` for a child shows the **root's** verdict: a changed root definition
is a changed definition for every child. It also adds the launch context verdict. A rejected
change is restored from the root's anchor, through the existing flow on the root.

## 5. The child mutation arm

### 5.1 One transaction

```ts
// src/core/orchestration/ChildDefinitionTransaction.ts
export class ChildDefinitionTransaction {
  static mutate<T>(
    stateRoot: string,
    address: ChildRunAddress,
    expectedRootRevision: number,
    transform: (joined: WorkingFile) => { workingFile: WorkingFile; result: T },
    options: { action: RunContinuationAction; allowActiveTarget: boolean; lineageRepository: … }
  ): Promise<{ result: T; definitionRevision: number; descriptorRevision: number }>;
}
```

Order:

1. **Preflight, no locks.** Refuse a newer `run.json` or root file, a legacy, orphaned or
   untrusted child, or a pending rewind on the child (Q4).
2. **Locks.** Take `withFileLock(root descriptor)`, then `withFileLock(root run file)`, then
   `withFileLock(child run.json)`. This is the spec's "parent run file, then child `run.json`;
   never the reverse", with the root's descriptor first as in RCS (`:1343`/`:1359`). No other
   writer holds a child `run.json` lock while taking a root lock: child flushes take only their
   own `run.json` lock, and root flushes take only the root run-file lock. So there is no cycle.
3. **Read and check.** Read the root file under its lock, verified. Check the root revision
   against `expectedRootRevision` (`assertDefinitionRevision`). Refuse a root descriptor
   `pendingEdit` (a rewind of the root). Read the child's `run.json` and each level's launch
   context, then build the join.
4. **Run the transform.** It is the same function the top-level static path runs on a
   `WorkingFile` (§5.2), so the guards come for free.
5. **Nested-path guard** (§5.3).
6. **Validate the new child definition.** Run `inlineWorkflowIssues` on the new authored body,
   `inlineForbiddenKeyIssues`, and the `maxSteps` check against the child's built root
   (`resolveWorkflowMaxSteps` + `resolveEffectiveMaxSteps`, as RCS `:485`).
7. **Commit.**
   - `toAuthoredInlineDefinition(newChildProjection, oldAuthored)`.
   - `replaceInlineWrapper(level1Wrapper, deeperPath, authored)` (`src/core/InlineProjection.ts:152`).
   - Write the root file through RCS's anchored `writeWorkingFileAtomic` with
     `definitionRevision + 1`. The root `_runtime` and every other step, the level-1 wrapper's own
     `_runtime` included, are copied from the disk read. That avoids
     `PromptQueue.replaceStepInOperation`, which resets `_runtime` to `{ stepId }`
     (`PromptQueue.ts:3266-3267`).
8. Write `run.json` with `lastActivityAt` (and `joinedRevision`) under its lock. Release the
   locks, then do the in-process nudges (§4.4).

The root's own live instance is never used for the write. Its queue would refuse a started
wrapper (`assertEditableDuringExecution`), and `replaceStepInOperation` would strip the wrapper's
runtime. The probe shows the file write is adopted correctly (spec "Phase 4 spike").

### 5.2 Reusing the top-level transforms

`RunContinuationService` already separates "read and lock" from "transform a `WorkingFile` and
check". Extract each transform as a pure function over `(source: WorkingFile, …)`:

| Action     | Today (RCS)                                                   | Transform extracted                                                                                      |
| ---------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| append     | `appendStepsToRun` `:416` (body `:480-595`)                   | `transformAppend(source, tail, position, globalMaxSteps)`: insert index, `immutablePrefixLength`, shifts |
| join group | `appendStepsToActiveParallelGroup` `:624`                     | `transformJoinActiveGroup` (the child's `activeParallelGroup` comes from `run.json`)                     |
| edit       | `editStepAtRun` `:986`                                        | `transformEdit`: `assertEditableDuringExecution` `:1634`, `assertStepHasRequiredContent`, positions      |
| remove     | `removeStepsAtRun` `:1065`                                    | `transformRemove`                                                                                        |
| reorder    | `reorderStepsAtRun` `:1145` → `reorderStepsWithOrder` `:1241` | `transformReorder` (`getReorderableStepIndices` `:233`, `assertPendingReorderIsSafe`)                    |
| undo/redo  | `WorkingFileManager.syncStepsForUndoRedoAtRun` `:2864`        | `transformUndoRedo` (`assertUndoRedoPreservesExecutedSteps`, §6)                                         |
| finalStep  | `WorkingFileManager.updateFinalStepAtRun` `:2594`             | `transformFinalStep` (refused once the child's final step has started, as `assertStepMutable`)           |

The top-level statics call the same transforms after their own locks, so the guards are written
once. This answers the spike's question "whether the guards work on a joined view without
rewriting each one": they work, because the joined view is a `WorkingFile`.

The in-flight rule follows RCS: a child in RUNNING/PAUSING/CANCELLING is refused unless
`allowActiveTarget` holds (RCS `:290-298`). That needs a live executor covering the child
(`lockCovers`, `WorkflowLockInspector`), and either the child's own execution (MCP) or an
in-process instance that owns it.

### 5.3 The nested-path exception

This is the exception to the parent's started-wrapper guards. `commitInlineWrapper`
(`WorkflowOrchestrator.ts:4629`) refuses a started wrapper with `assertStepMutable`, and
`wrapperReadOnlyState` (`InlineProjectionResolution.ts:146`) does the same. Both keep refusing
every write except the transaction's. The transaction checks:

1. **Only the addressed body changed.** The new root file equals the old one except at the
   wrapper chain named by `address`, compared with `isDeepStrictEqual` on the definitions.
   Every other root step, every wrapper's non-`workflow` keys and every sibling inside the chain
   must be unchanged.
2. **Below the child's executed steps only.** Run `assertStartedStepPositionsPreserved(joinedBefore,
joinedAfter)` and an executed-definition check on the child's joined steps (the body of
   `assertUndoRedoPreservesExecutedSteps`, `UndoRedoStepGuard.ts:10`): no started or terminal
   step may change or move. The same applies to the child's `finalStep` once it has started.
3. **Ancestors too.** At every level above the target, the wrapper that leads to the target must
   be a started step of its own level, and its definition may change only inside its own
   `workflow`. Check 1 already guarantees that. This check documents why a deeper change never
   needs the ancestor child's permission: to the ancestor, the change sits inside a step that has
   already run, which is exactly what the spec allows.
4. **`assertRuntimeKeysStable`.** Every `stepRuntime` key with content still names a step whose
   authored definition is unchanged (§2.1).

A **definition-mode frame below a started ancestor** is editable through this arm too. That is a
level-_k_ wrapper which has not launched yet, inside a level _k − 1_ child that is running or
finished. To the transaction it is a pending step of the level _k − 1_ child: the target is the
level _k − 1_ child and the transform is an edit of that pending step. Phase 3 shows such frames
read-only. Phase 4 lifts that for exactly this case (§8.3).

### 5.4 Idle parent, running parent, other process

| Situation                                  | Definition write                                                                                                                                                | Running the follow-up                                                                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Root idle or terminal, no lock             | Transaction                                                                                                                                                     | This process acquires the tree (§7.2)                                                                                                     |
| Root executing in this process             | Transaction. The root adopts on its next flush; the root revision moves, so a root edit in flight is refused and resynced (probe test 2)                        | The child joins the root's lease as a member (`RunnerLockCoordinator.joinTree`, `:118`), concurrent (Q6)                                  |
| A child of this tree direct-continued here | Transaction                                                                                                                                                     | A second child joins the same in-process host lease (§7.2). Continuing the root is refused while the host lease is held (Q7)              |
| Another process holds the tree             | Transaction. Definition writes need only file locks, so the root's executor in that process adopts on its next flush, and its child watcher picks up the change | Refused, as for any executing run (`lockCovers` + `ExternalExecutionResolver`). The composer's **Queue** still works; **Run** is disabled |

The spec frames this as "a follow-up while the parent runs goes through that live parent". The
**definition write** never does: it always goes through the transaction, which the probe proves
safe. Only **execution** goes through the live tree, by joining its lease.

### 5.5 Callers

- **`RunContinuationService`.** Each static, given a `ChildRunAddress`, delegates to the
  transaction with its extracted transform. `assertChildRunActionAllowed`
  (`ChildRunDirectAction.ts:66`) stops gating append, edit, remove and reorder. It is kept for
  the actions phase 4 still refuses: rewind, Re-run and settings edits (Q3, Q4). The
  own-execution brand (`OwnChildRunAddress`, the `WeakSet`) is then dead and goes in step 16c.
- **Orchestrator.** `applyRunAddressedMutation` (`:6081`) stays typed `WorkflowRunAddress`. A
  run-mode INLINE address reaches `dispatchDefinitionMutation` (`:6193`) through
  `targetsInlineProjection`. `InlineProjectionService.applyEdit` (`:797`) then stages the edit on
  a session queue built from the **join** (`createSessionQueue` with `_runtime`, `currentIndex`
  and `executionState` restored), so `PromptQueue`'s own guards run. A new
  `port.commitChildDefinition({ address, authored, expectedRootRevision })` commits it through
  the transaction, in place of `commitWrapper`. The refusal path (`sendCommitFailed`,
  `reresolveClient`) is unchanged.
- **MCP.** Unchanged entry points; the attached child now routes to the transaction (§8.2).

## 6. Undo

- **Definition undo** is the webview's zundo history (`workflowStore.ts:1124`), sent as
  `UNDO_REDO_SYNC` with the full steps, groups and `finalStep`
  (`WorkflowStepHandlers.syncUndoRedo`, `:545`). In a run-mode frame it reaches the inline arm of
  `syncStepsForUndoRedo` (`WorkflowOrchestrator.ts:7157`). The session queue is built from the
  join, so `PromptQueue.syncStepsForUndoRedo`'s `assertUndoRedoPreservesExecutedSteps`
  (`PromptQueue.ts:3626`) runs against the child's runtime. The commit is a wrapper replacement
  through the transaction, which also re-checks the guard under the locks with `transformUndoRedo`.
  This is the spec's "wrapper replacement in the parent run".
- **`runtimeArchive`** stays in the live child queue (spec). The session queue has its own,
  which is enough: an undo can only bring back a pending step, which has no runtime to restore.
- **Workflow-name and properties undo** in a run-mode frame are refused (Q3). The client gets
  `refreshDefinitionMutationView`, as for any refused undo.
- **File-change undo** (phase 3, `UndoRedoCoordinator`) is unrelated. It restores workspace
  files from a child attempt's snapshots, checks the root tree in flight, and never touches a
  definition. The two coexist the way they do at the top level: Ctrl+Z in the step list is
  definition undo; **View N changes** and a step's changes button are file undo.
- **Zundo reset.** `RUN_VIEW_LOADED` for the acting client must not clear its history after its
  own commit. The transaction's commit republishes revisions first
  (`publishRunRevisionsToViewers`, core instructions) and the run-mode frame keeps the
  "identity before snapshot" order the root uses.

## 7. Resume and continue

### 7.1 D6 (the parent's step re-enters its child)

D6 is unchanged in shape (`resolveRecordedChildRun`, `SubWorkflowStepRunner.ts:1125`): no record
or a missing attempt starts a new attempt, a `COMPLETED` child settles from its runtime, and
anything else is continued. Three differences:

- `SubWorkflowLauncher.startChild`'s resume branch (`:244`) reads the expected revision from the
  **root** run file, not the child manifest's `definitionRevision`, because the child's joined
  revision is the root's.
- The continued child rebuilds from the **current** wrapper and its recorded inputs. That makes
  follow-ups appended while it was stopped part of the continue.
- A **legacy** record (§2.5) launches a new attempt.

**Contradiction:** the spec says "Resume/continue of a child rebuilds from the parent step at the
parent revision recorded in the launch record". That can't be done and shouldn't be. A run file
holds only its current definition, and older revisions exist only as
`DEFINITION_REVISION_COMMITTED` snapshots (`TimelineRecorder.commitDefinitionRevisionIfNewer`,
`:426`), which are committed lazily, before a revision's first output. A wrapper launch produces
no output in the parent, so the launch revision is often never committed. Rebuilding at that
revision would also drop the follow-ups the continue exists to run.

What the launch record actually freezes is the **inputs**: the inherited parent root, host vars
and settings defaults. Those are what a later parent or settings change must not alter. The
recorded parent revision (`parentScope.definitionRevision`) stays what it is today, the bound
for `$parent:` reads, and it also tells the rebuild check that the wrapper body has not changed
(§3.4).

### 7.2 Direct continue of a child (follow-ups)

`WorkflowInstance.executeContinuationAtAddress` (`:3216`) gains a third mode beside "top-level"
and "D6 with `subWorkflowOptions`": `childContinuation: { treeLease?: RunnerTreeLease }`. The
`ChildRunDirectActionError` at `:3223` and `assertNotDirectChildResume` (`:3566`) then refuse only
a child continue with neither option.

- **Instance.** The registry creates or reuses a launcher-owned instance
  (`createLauncherOwnedInstance`, `WorkflowInstanceRegistry.ts:247`). Children emit no
  `WORKFLOW_ADDED`, and attention folds onto the root as today.
- **Lock.** Today a child queue has no `workflowKey`/`runRef`, so `ensureRunnerLock`
  (`RunnerLockCoordinator.ts:147`) silently takes **no** lock unless the child is a tree member.
  A direct continue must never reach that branch. A new `RunTreeLockHost` per root lives in
  `WorkflowInstanceRegistry`, and every execution in a tree that has no live root executor goes
  through it:
  - The first executor acquires the root lock with `runRef = root` and
    `executingChildren = [path]` (phase 2 note §4, "cross-process direct child continue").
  - Later executors join that lease as members.
  - The lock is released when the last one leaves.
  - The host does the heartbeat and stop polling; `stopChild` routing is unchanged.
  - If the root itself is executing in this process, the child joins the root's lease instead
    (`getTreeLease`, `:139`).
- **No settlement into the parent.** The parent step settled long ago. A direct continue records
  nothing in the parent's timeline or `_runtime`. The row reflects it through "+N follow-ups" and
  the child's own runtime.
- **Pending rewind inside a child** ("continue from step N" on a child step) is refused in phase 4
  (Q4).

### 7.3 `finalStep` passes

- Each pass's child is built from the same `finalStep.workflow`, so a follow-up appended in pass
  N's child is part of pass N + 1, as the spec intends. **But this is not true today within one
  live parent execution:** `mergeDiskDefinition` adopts only steps and groups, and the executor
  reads the final step from the in-memory `workflowFile`. Step 14d makes the merge adopt the disk
  `finalStep` definition, and extends the probe tests to a final-step wrapper.
  `writeQueueState` already keeps the disk's `finalStep` definition
  (`WorkingFileManager.ts:3487-3501`), so only the adoption is missing.
- D6 for a pass uses `childRunsByPass[pass]` (unchanged).
- A new pass's launch takes a **new** launch record. Its `inherited` root can therefore differ
  from pass N's, if the parent root changed in between. That is the same as a sequential step
  launched later.

### 7.4 Parallel members

A member launches from the definition its group preflight prepared
(`prepareParallelSubWorkflowMember`, `:954`). That preparation now produces the
`ChildDefinitionInputs` and the built definition together. A follow-up into a member's child after
the group started edits that member's wrapper body. That is below a started step, so it is
allowed, and the group's preflight copy is never re-read.

## 8. Surfaces

### 8.1 CLI

- `ctrlyoke continue --run <ref> --child <sel>` and `ctrlyoke append --run <ref> --child <sel>`
  are accepted. The refusal at `cli.ts:995-999` stays only for `run --run … --child` (Q12).
  `append` is the transaction, and `append --continue`/`continue` add §7.2's direct continue
  under the CLI's own `RunTreeLockHost`.
- If another process holds the tree, the CLI exits with the code it uses for any executing run
  (unchanged).
- `--child` without `#attempt` resolves to the latest attempt (`resolveChildRunSelector`). A
  `finalStep` child still needs `final-<pass>`.
- JSON: the existing `append`/`continue` envelopes gain `child` (additive).
- Docs: `docs/cli/ctrlyoke.md`, `docs/cli/ci.md`.

### 8.2 MCP

- **Own execution.** `CTRLYOKE_WORKING_FILE` names the child's `run.json`. `requireRunAddress`
  (`mcp-server.ts:3066`) parses it with the widened `parseRunAddressFromWorkingFile`, and
  `readAttachedRun` (`:3297`) reads the join instead of schema-checking a definition file.
  Append, edit, remove and reorder from the child's own agent now edit the root's wrapper through
  the transaction. That is the behaviour change in the model: dynamic extension inside a child
  is persisted in the parent run (see Q5 for `finalStep`).
- **Descendants.** `append_step`, `edit_step`, `remove_step` and `reorder_steps` gain the optional
  `run: { workflowKey, runRef, child }` the read tools already take (`src/utils/McpToolDefinitions.ts:182-203`).
  It is allowed only for the attached run and its descendants, under the same path-prefix and
  lane rule as reads (`assertGroupMemberMayReadDescendant`). An ancestor or sibling is refused
  (**Decision**, Q9). This is additive.
- Responses carry `child` (as 4b did for reads).

### 8.3 Dashboard

- **Run-mode frames become editable.** `applyReadOnly` (`InlineProjectionService.ts:1658`) stops
  forcing read-only for a run-mode frame (its comment says "phase 4 adds follow-ups"). A run-mode
  frame's session is the join (§5.5). The step list then behaves like a finished top-level run:
  - executed steps are read-only;
  - pending steps can be edited, dragged and deleted;
  - **+ Add step**, insert, and the step editor's Save work for pending steps;
  - the properties panel stays read-only (Q3).

  The router's run-mode gate (`isInlineRunViewAllowedRequest`) admits the definition-mutation
  types for run-mode frames, minus the settings types.

- **Follow-up composer.** It is enabled in run mode. **Queue** sends `APPEND_STEP` with the frame's
  INLINE address; **Run** appends and continues the child (§7.2).
  - When another process holds the tree, **Run** is disabled with the existing "running in
    another process" tooltip and **Queue** stays enabled.
  - While the child runs in this process, **Queue** follows the top-level rules for a running run.
  - The phase 3 tooltip ("Follow-ups in a sub-workflow arrive in a later version…") is deleted.
- **Header.** **Continue** appears on a stopped or failed child, as for a top-level run. It is the
  same direct continue. **Re-run**, **Resume** of the root, **Schedule** and **Save** stay hidden
  in run mode. **Edit in a new run** stays.
- **"The parent has continued past this step" note** (spec, Resolved questions). It is an
  `InlineProjectionBanners` banner on a run-mode frame, with the spec's text, shown when the
  frame's attempt is settled in its parent. That holds when the parent's timeline has a
  `SUB_WORKFLOW_SETTLED` for this `segment#attempt` (the row reader already streams these), or
  when the attempt is not the one the parent step records (an older attempt). It is never shown
  while the parent step is still waiting on this child.
- **Definition-mode frames under a started ancestor** (§5.3, last paragraph) become editable when
  their wrapper step has not started in its own level's child. `wrapperReadOnlyState` stays the
  rule for the level-1 wrapper of a definition-mode chain whose level 1 has not run.
- **Edit in a new run** (`WorkflowOrchestrator.editInlineInNewRun`, `:5871`) is unchanged. After
  a follow-up the viewed run's wrapper differs from an unstarted run's, so the reuse rule seeds a
  new run, which carries the follow-up.

### 8.4 New Run (Don't Start) and Re-run carry the change

Nothing new is needed. The follow-up is in the root run file's wrapper. `seedNewRun`
(`WorkingFileManager.ts:1581`) copies the definition and strips `_runtime` (the wrapper's
`childRun` record included), and Re-run seeds the same way. The spike test (14e) asserts it end to
end: append in a child, then **New Run (Don't Start)**, then the new run's wrapper holds the
step.

### 8.5 "+N follow-ups" on the summary row

**Definition.** For one child attempt, N is the number of queue steps in its current joined
definition at positions at or after `stepCount`, where `stepCount` is the child's queue length when
its parent last settled this attempt:

```
N = max(0, joined.steps.length − latestSettlement(segment#attempt).stepCount)
```

- `SubWorkflowOutput` gains `stepCount?: number` (additive, timeline schema 3), written by
  `recordSubWorkflowSettlement`. A settlement without it (older, or failed before launch) shows
  no note.
- Only queue steps count. The child's own final step is fixed.
- A follow-up counts whether or not it has since run. It is a change the parent didn't use.
- For a `COMPLETED` child the count is exact: all `stepCount` steps ran, and §5.3 makes them
  immutable. For a failed or stopped child, removing an original pending step and appending one
  can under-count. That is acceptable for a hint; the steps list is exact.
- A later D6 re-entry that settles the attempt again records a new `stepCount`, so N resets. The
  parent has then used them.
- Data: `ChildRunRowData.followUps?: number` (additive), computed in `ChildRunRowReader`. The
  settlement is already streamed and the joined step count is already read. UI:
  `ChildRunRowView` shows "+N follow-ups" beside the step count.
- `ctrlyoke status`, `history steps` and MCP `workflow_status` do not show it (Q10).

## 9. Persisted-format and protocol impact

| Store / contract                              | Change                                                                                                  | Bump?                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `run.json` (new)                              | `PERSISTED_STORES.CHILD_RUN_STATE` v1                                                                   | new store                                  |
| Child `workflow.ctrlyoke.json`                | No longer written; phases 2–3 copies read-only (§2.5)                                                   | n/a (unreleased)                           |
| Timeline (3)                                  | `launchContext.definitionInputs`; `SUB_WORKFLOW_SETTLED.stepCount`                                      | no (optional fields)                       |
| Run file (4)                                  | none (wrapper bodies are ordinary definition)                                                           | no                                         |
| Definition anchors (1)                        | a child anchor holds `launchContextHash` and an empty definition                                        | no                                         |
| Runner lock (2)                               | a direct-continue holder names the root `runRef` with `executingChildren`; written by phase 2 already   | no                                         |
| Run bundle (2)                                | child `run.json` entries                                                                                | no (older importers already drop children) |
| CLI `continue`/`append --child`; JSON `child` | accepted (previously a usage error)                                                                     | additive                                   |
| MCP mutation tools                            | optional `run`; responses carry `child`                                                                 | additive                                   |
| Webview protocol                              | run-mode mutations admitted; `ChildRunRowData.followUps`; `INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING` | n/a                                        |

## 10. Risks and open questions

**Questions for Nathan** (each with the recommended answer)

- **Q1: where the launch record lives.** Recommended: the child manifest's
  `launchContext.definitionInputs`, protected by the existing `launchContextHash`. Alternative,
  as the spec says: `run.json`, with a new anchor hash and verifier, carried forward by every
  runtime writer.
- **Q2: phases 2–3 child copies.** Recommended: read-only legacy display until phase 6. A D6
  re-entry starts a new attempt. Alternative: refuse to read them at all (they are dev data), which
  loses their history view.
- **Q3: a started child's root settings** (model, harness, vars, conditions). Recommended:
  refused in phase 4. Only steps and the final step can change, which is what "append, edit,
  remove or reorder steps" covers. A settings edit would also have to change the launch record.
- **Q4: "continue from step N" inside a child.** Recommended: refused in phase 4. A pending rewind
  keeps a full pre-rewind file and spans two files for a child (root definition + `run.json`).
  Rewinding the parent to before the wrapper still works and creates a new attempt.
- **Q5: dynamic extension in a `finalStep` child.** An orchestrating child that appends its own
  steps over MCP now persists them in the parent's `finalStep.workflow`. Pass N + 1 then starts with
  pass N's appended steps. The spec calls that intended for follow-ups. For a Spec-Driven-Loop
  style child it makes each pass rerun the previous passes' work. Recommended: keep one
  definition (no exception for the child's own appends), and document it on
  `sub-workflow-steps.md` with the advice to put a self-extending child at a queue step.
  Alternative: keep appends from the child's own execution in `run.json` as runtime-only steps.
  That reintroduces a second definition home, which is what phase 4 removes.
- **Q6: a direct child continue while the root runs in this process.** Recommended: allowed (the
  spec has no confirmation). The child runs `concurrent` (no TTY, like a parallel member) and
  shares the root's checkout unless it has its own worktree. Concurrent edits to the same files
  are the user's choice, as with a parallel group.
- **Q7: continuing the root while a direct-continued child runs.** Recommended: refused until the
  child settles ("A sub-workflow of this run is running"). Otherwise the root would have to take
  over a lease another executor holds.
- **Q8: the joined revision is the root's.** Recommended: accept the coarseness. A child edit and
  an unrelated root edit can conflict, and the loser is resynced and retried, as two edits to one
  top-level run are.
- **Q9: MCP mutations on descendants.** Recommended: the attached run and its descendants only,
  with the read rule's lane restriction.
- **Q10: "+N follow-ups" outside the dashboard.** Recommended: dashboard only in phase 4.
  `history steps` could add it later.
- **Q11: launch inheritance root** (§1.2). Recommended: switch the launch to
  `authoredWorkingRoot` in 14a, so launch, projection, preview and Test run agree, and record it.
  Alternative: record the settings-backfilled root as the launch uses it today.
- **Q12: `run --run <ref> --child`.** Recommended: stay refused. `continue --child` is the one
  spelling.

**Risks**

- **The reader fan-out is wide (~40 sites, §1.3), not deep.** `run.json` has a new name, so every
  missed reader fails with `ENOENT` in `npm test` rather than reading the wrong thing. Step 14b's
  invariant is a grep: no production `runAddressFilePath` call with a value that can be a child
  address outside `ChildRunStore` and the legacy reader.
- **Root write amplification.** Every child follow-up and every self-extending child's MCP append
  rewrites the root run file and moves its revision. Root viewers get an identity republish and
  run-mode frames re-resolve. That cost is the same as an MCP append to a top-level run, which
  already happens per call.
- **Root revision conflicts during heavy dynamic extension.** A root flush is a runtime write
  (`max`), never a conflict. Only local root definition edits can be refused, and they are resynced.
- **A child's own runtime flush races a transaction.** The flush holds only `run.json`'s lock,
  and the transaction takes it third. The flush reads the root unlocked, but root writes are
  atomic renames, so it sees the old or the new definition, and the next flush converges. A step
  added after the flush's read is merged on the next one.
- **Positional keys** hold only while runtime-bearing steps never move. `assertRuntimeKeysStable`
  makes that a checked invariant rather than an assumption.
- **Phase 5 dependency.** A file child launched **inside** a child has no authored place for its
  `resolvedWorkflow` snapshot: the launching step is nested inside an inline body, where
  `_runtime` and launch data are forbidden. Phase 5 should store a nested file child's snapshot
  in that child's launch record (`definitionInputs.source`), which then makes the snapshot its
  definition home. Mark this in the phase 5 design. It does not change phase 4.
- **Cross-process watchers outside the workspace** poll once a second
  (`PromptFileWatcher.startPollingIfNeeded`). A follow-up written by the CLI reaches a live VS Code
  child within that second.
- **Is the fallback needed?** No. The two things the spike was to settle are settled on paper:
  the lock order (§5.1, no cycle) and guards on a joined view (§5.2, the transforms take a
  `WorkingFile`). The third, rebuilt == launched, holds by construction (§3.4). Round 14 still
  ends with the spec's gate: if the shadow equality test (14a) cannot be made to pass without
  per-field special cases, stop and take the fallback.

## 11. Step breakdown

Each step is one session and leaves `npm test` green. Docs land with the step that changes what
users see.

**Round 14: the spike scope**

1. **14a. Builder, launch record, shadow `run.json`** (behaviour-neutral).
   - `ChildDefinitionBuilder.ts` (`buildChildDefinition`, `joinChildRun`, `splitChildRun`).
   - `ChildRunLaunchContext.definitionInputs`; the launch computes the inputs and builds through
     the builder (switching to `authoredWorkingRoot` if Q11 says so).
   - `PERSISTED_STORES.CHILD_RUN_STATE`.
   - Every child runtime write also writes `run.json`, so the legacy file and `run.json` coexist.
   - Tests: builder unit cases (§3.4); `assertChildJoinMatchesLegacy` in the two sub-workflow
     integration suites.
   - Invariant: production still reads only the legacy file.
2. **14b. `ChildRunStore` and the engine on the join.**
   - `readJoined`/`readRunFile`/`writeState`/`stamp` with the root cache, and the trust rule.
   - `WorkingFileManager` child mode (§4.3). The launch builds in memory and publishes `run.json`
     only, with no child `workflow.ctrlyoke.json`.
   - The engine and orchestration readers in §4.2's first three groups. The watcher watches the
     root file. `reconcileResidentWithRunFile` covers children.
   - Legacy read-only (§2.5).
   - Tests: the integration suites unchanged; legacy fixture readable and read-only; tampered
     launch context → untrusted; orphaned wrapper → notice.
3. **14c. The remaining readers.**
   - CLI (`history show/steps --child`, `run --json` levels), MCP reads and the attached run,
     status and descendant scanners, the row reader's stamp, bundles (`run.json` export/import),
     the shown-child watch (root file), `ExternalExecutionResolver`, stale reclaim.
   - Tests: one synthetic tree per reader (`childRunTree.ts` writes `run.json` +
     `definitionInputs`); bundle round trip.
   - Invariant: the §10 grep.
4. **14d. The append arm.**
   - `ChildDefinitionTransaction` with `transformAppend` and `transformJoinActiveGroup` extracted
     from RCS (the top-level statics call them too); the nested-path guard (§5.3);
     `assertRuntimeKeysStable`; in-process nudges.
   - `mergeDiskDefinition` adopts `finalStep`.
   - MCP own-execution append routes through it.
   - Tests: the probe pair extended to the transaction, with the parent idle and with the parent
     running (queue and final-step wrappers); a concurrent child flush; lock order under
     contention; refusal of an executed-step change, a sibling change and a newer `run.json`.
5. **14e. Direct continue, end to end.**
   - `RunTreeLockHost`; `executeContinuationAtAddress` `childContinuation`.
   - `ctrlyoke append --child` and `continue --child`.
   - The minimal undo: the transaction's `transformUndoRedo`, plus the run-mode inline arm of
     `syncStepsForUndoRedo`.
   - Spike acceptance test: append to a finished child, continue it, it runs the step, the
     parent's **New Run (Don't Start)** contains it, and undo of the append from the child view
     removes it again (CLI integration and `subWorkflowHost.integration.test.ts`).
   - Docs: `docs/cli/ctrlyoke.md`.

   **Gate:** review round 14 against §10's fallback condition before starting round 15.

**Round 15: the full mutation arm**

1. **15a. Edit, remove, reorder and final-step edits** through the transaction (transforms
   extracted, top-level statics call them). MCP edit, remove and reorder from the child's own
   execution, and the descendant `run` argument (§8.2).
   - Tests: each action on idle, running and paused children; reorder around a running parallel
     group in a child; descendant and lane refusals.
2. **15b. Dashboard host.**
   - Run-mode sessions from the join; `commitChildDefinition`.
   - `applyReadOnly` lifted for run mode, and for definition-mode frames below a started ancestor.
   - Router gate admits mutations; the inline undo arm.
   - Tests: `InlineProjectionService` and router Mocha cases (stage, commit, refuse, re-resolve,
     undo against executed steps).
3. **15c. Webview.**
   - Composer enabled (Queue/Run, the other-process rule), step editing in run mode, header
     **Continue** for a child, the "parent has continued past this step" banner.
   - Tests: Vitest for each.
   - Docs: `sub-workflow-steps.md` (follow-ups in a child), `dashboard.md`.

**Round 16: follow-ups, cleanup**

1. **16a. "+N follow-ups".** `SubWorkflowOutput.stepCount`, `ChildRunRowData.followUps`,
   `ChildRunRowView`; docs.
2. **16b. Concurrency rules.** Q6 (concurrent child under a running root) and Q7 (root refused
   while a host lease runs), with tests. `stopChild` and Stop from a run-mode frame for a
   direct-continued child.
3. **16c. Deletions.** The own-execution brand (`OwnChildRunAddress`, `ownExecutionOf`,
   `OWN_EXECUTION_ACTIONS`). `assertChildRunActionAllowed` narrowed to rewind, Re-run and settings.
   The phase 3 composer tooltip. `createChildRunDraft` and the child staging draft. The 14a
   shadow writes.
   - `CHANGELOG.md` **Added** entries rewritten for follow-ups in sub-workflows.
   - Invariant: `grep "workflow.ctrlyoke.json"` under a child path occurs only in the legacy reader.

## 12. Proposed spec amendments

- **The model, item 1:** "a child's definition exists only in its parent run" → "…only in its
  **root** run's file: a nested child's definition is a wrapper nested inside its ancestors'
  wrappers". Lock order: "root run file, then the child's `run.json`".
- **Execution: the joined view, Loading a child:** the launch record is in the child manifest's
  `launchContext.definitionInputs` (hash-protected by the existing anchor), not in `run.json`.
  `run.json` holds runtime only. An unverifiable launch record makes the child read-only.
- **Execution, Resume/continue:** replace "rebuilds from the parent step at the parent revision
  recorded in the launch record" with "rebuilds from the parent step's current definition and the
  launch record's inputs (inherited parent root, host vars, settings defaults); the recorded parent
  revision bounds `$parent:` reads and checks the rebuild".
- **Execution, `finalStep`:** add "requires the live parent to adopt the disk `finalStep`
  definition on merge (phase 4 change)".
- **Execution, Runtime files:** "so most stay unchanged" → "each switches from a child path to the
  run address (`ChildRunStore.readRunFile`); their logic is unchanged".
- **Locks:** the definition write never goes through the live parent; only execution joins the
  live tree. A direct continue with no live root takes the root lock through an in-process
  `RunTreeLockHost`; continuing the root while one is held is refused.
- **Phase 4 scope:** settings edits and "continue from step N" inside a child stay refused
  (`ChildRunDirectActionError`); `run --run --child` stays refused.
- **Dashboard, "+N follow-ups":** N = queue steps beyond the step count recorded in the parent's
  latest settlement of that attempt (`SubWorkflowOutput.stepCount`).
- **Resolved questions, the note:** shown on a run-mode frame whose attempt the parent has settled
  (or no longer records); never while the parent step still waits on it.
- **Phase 4 spike:** record that the fallback was not taken, if round 14's gate passes.
- **File children (phase 5):** a file child launched inside a child stores its snapshot in its own
  launch record.
- **Inline launch inheritance:** a child inherits the parent's authored root
  (`authoredWorkingRoot`), not its settings-backfilled one (if Q11 is accepted).
