# Sub-workflow child runs: phase 5 design (file snapshots)

**Status:** design note for phase 5 of `dev/backlog/SUB_WORKFLOW_CHILD_RUNS_REDESIGN_PLAN.md` (the
spec), written in round 21 (21-design) for review in round 22. It covers the spec's "File
children" section, the file-child half of "The model" item 1, the round 14 Decisions that deferred
work to phase 5 ("File children keep the phase 2 self-contained layout until phase 5", "Not
applied: … a nested file child stores its snapshot in its own launch record", "An inline child
below a file child keeps the self-contained phase 2 layout until phase 5"), Test run on file
children, and the end of the self-contained child layout. It extends what phase 4 built for inline
chains (`dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE4_DESIGN.md`, "the phase 4 note"): stable inline
ids, `ChildRunStore`'s join-on-read, `rebuildChildChain`, the launch record in
`launchContext.definitionInputs`, `ChildDefinitionTransaction`, the tree lock and
`assertJoinedChildrenHaveNoCopy`. Symbols were checked against `4a4b6d5cb`. **Decision** marks a
choice the spec leaves open; **Contradiction** marks something in the spec that the code makes
wrong or unimplementable as written. The review accepted PD1–PD18 and decided the phase 5 questions in §11.

## 0. Summary

- A file child's definition is read once, at its first launch in a parent run, and recorded on the
  launching wrapper step as **`resolvedWorkflow { definition, sourcePath, sourceHash, loadedAt }`**,
  a sibling of `workflow` (§2). The wrapper sits wherever the step sits: a root step, a step inside
  an inline body, or a step inside another file child's snapshot. So every definition in a run
  tree, inline or file, lives in the **root run file**, and phase 4's transaction, lock order and
  join work unchanged in shape.
- The snapshot's `definition` is stored in the **inline-body shape** (an authored queue with
  `parallel:` items) plus the file-only root keys, with stable inline ids at every depth (§2.3,
  §2.4). Every inline helper (projection, `replaceInlineWrapper`, the id fill, the transforms)
  then works on it through one **body accessor** (§4.1).
- One snapshot per wrapper per parent run, **shared by every attempt and every `finalStep` pass**,
  per member for parallel groups (§2.5). It is dropped only when the wrapper's `workflow` value
  changes, or when the run is seeded (Re-run, New Run (Don't Start), Edit in a new run), which
  strips it with every other run-only field (§2.6).
- **One launch path** (§3). Sequential dispatch and group preflight read the file, record the
  snapshot through a new root-only transaction, `ChildSnapshotRecorder.record` (§3.3), and launch
  every child, inline or file, through `loadFromMemoryOrThrow` → `loadJoinedChildLaunch` with a
  `ChildDefinitionSeed`. `buildChildDefinition` gains a file branch with "file rules" (no
  inheritance; own vars, defaults and trusted roots; host `--var` on top) (§4.3).
- Every child becomes **joined**: `run.json` plus manifest, no child `workflow.ctrlyoke.json`
  anywhere. The self-contained writer, the own-execution brand and every self-contained
  execution and mutation branch are deleted. Children written by phases 2–4 that are
  self-contained become **legacy** read-only display through the one existing legacy branch,
  deleted in phase 6 (§8).
- Follow-ups, undo, CLI `--child`, MCP descendant mutations, Continue and Stop work on file
  children exactly as on inline ones, through the same transaction. The transaction's lock order is
  unchanged; its guards gain a file arm (§5).
- The dashboard shows a file child in **definition mode** once a snapshot exists and edits it in
  run mode; Test run targets the snapshot; a **source-changed notice** appears when the file no
  longer hashes to `sourceHash` (§6, §7). Re-run re-reads the file by construction; nothing
  re-reads it within a run.
- Schema: `subWorkflowStep.resolvedWorkflow` is an additive, run-file-only field (`npm run
schema:update`, no `schema:bump`), refused in authored input like phase 4's inline ids (§9).

## 1. Where phase 5 starts

### 1.1 How a file child launches today

1. **Prepare** (`SubWorkflowStepRunner.prepareSubWorkflowLaunch`, `:785`). For `workflow: <path>`
   it resolves the path (`resolveSubWorkflowReference`, against the parent's
   `sourceDefinitionPath`), checks the ancestor chain for a cycle (D10) and returns
   `source: { kind: FILE, resolvedPath }`, **unparsed**. Only a parallel member is parsed here, by
   `parseSubWorkflowChild` (`:905`): it reads the file content (kept for
   `hasSubWorkflowChildChanged`, `:972`), calls `PromptFileParser.parsePromptFile` (which reads the
   file a second time), validates it with `validateWorkflowSteps` and puts the flat
   `ParsedPromptFile` in `source.parsed`. `prepareParallelSubWorkflowMember` (`:997`) re-parses a
   member whose file changed between group preflight and its own dispatch.
2. **Launch context** (`buildLaunchContext`, `:608`). For a file child: `sourceDefinitionPath` and
   `trustIdentityPath` are the resolved path, `sourceCheckoutRoot` is the parent's execution
   checkout, `ancestorPaths` gains the path.
3. **Load** (`SubWorkflowLauncher.startChild`, `src/core/orchestration/SubWorkflowLauncher.ts:241`,
   FILE branch `:299`) → `WorkflowInstance.loadPromptFile` (`:2213`): parses (again) unless handed
   `parsed`, applies the host's `prepareParsedWorkflow` (the CLI's `mergeCliVarsIntoWorkflow`, so
   `--var` reaches file children, D11), `withPositionalStepIds`, test isolation, then
   `PromptFileLoader.loadPromptFile` → `loadParsedPromptFile` with
   `childLineageOptions` (`:2280`) `{ childRun }` → `PromptQueue.createWorkingFile` →
   `WorkingFileManager.createSelfContainedChildRunDraft` (`:1295`, the renamed
   `createFileChildRunDraft`) writes a staged **self-contained** `workflow.ctrlyoke.json`;
   `updateWorkingFileProperties` and `populateSettingsDefaults` backfill the root.
4. **Publish** (`PromptQueue.promoteChildRun`, `:2891` → `WorkingFileManager.promoteChildRun`,
   `:1601`). With no `definitionInputs` the publish is the non-joined branch of `publishChildRun`:
   `readCurrentDefinitionHead`, the anchored self-contained run file, an `initialDefinition`
   without ids.
5. **Everything below** a self-contained child stays self-contained:
   `WorkflowInstance.joinsInlineChildren` (`:2032`) is false for a child without
   `definitionInputs`, so `SubWorkflowStepRunner` (`:820`) builds no `ChildDefinitionSeed` for its
   inline children either.

An inline child, by contrast, is built by `buildChildLaunch`
(`src/core/orchestration/ChildRunStore.ts:235`) from the root run file's wrapper and loaded by
`loadJoinedChildLaunch` (`WorkflowInstance.ts:2461`), with no draft.

### 1.2 Inventory: branches on file vs inline and on self-contained vs joined

**P5** marks a row phase 5 changes; the step that changes it is in §12.

| Site                                                                                                                                                    | Branch today                                                                           | Phase 5                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `SubWorkflowStepRunner.prepareSubWorkflowLaunch` (`:785`), `parseSubWorkflowChild` (`:905`), `hasSubWorkflowChildChanged`                               | inline materializes; file resolves, parses only for a member, re-parses a changed file | P5 (23d1): reuse or read-and-record the snapshot; one seed for both kinds (§3.1); re-parse-on-change deleted |
| `SubWorkflowStepRunner.resolveRecordedChildRun` (`:1168`)                                                                                               | `recordedRun.legacy` / `!selfContained && !trusted`                                    | P5 (24c): `legacy` / `!trusted` only                                                                         |
| `SubWorkflowStepRunner.buildLaunchContext` (`:608`), `ancestorPathsForChild`                                                                            | file: own source and trust path, execution-frame ancestors                             | unchanged; the path is `resolvedWorkflow.sourcePath` (§3.6)                                                  |
| `WorkflowExecutor` `joinsInlineChildren` (`:296`), `WorkflowInstance.joinsInlineChildren` (`:2032`)                                                     | false below a self-contained child                                                     | P5 (24c): deleted; every launch is joined                                                                    |
| `SubWorkflowLaunchRequest.source` (`src/types/SubWorkflowTypes.ts:62`)                                                                                  | FILE `{ resolvedPath, parsed? }` vs INLINE `{ definition, displayName, … }`            | P5 (23d1): one shape with a required `definitionSeed` (§3.4)                                                 |
| `SubWorkflowLauncher.startChild` (`:241`, FILE `:299`; resume `:275`)                                                                                   | `loadPromptFile` vs `loadFromMemoryOrThrow`; resume reads `!joined.selfContained`      | P5 (23d1): one load call; resume always the root revision                                                    |
| `WorkflowInstance.loadPromptFile` child options, `childLineageOptions` childRun arm (`:2280`)                                                           | stages a self-contained child                                                          | P5 (24c): child arm deleted (top-level and Test-run loads keep the method)                                   |
| `WorkflowInstance.loadJoinedChildLaunch` (`:2461`), `adoptInheritedParentDefinition`                                                                    | inline only: inherited source and trust identity                                       | P5 (23d1): file seeds set their own source and trust identity (§3.4)                                         |
| `PromptQueue.createWorkingFile` childRun arm (`:2750`), `WorkingFileManager.createSelfContainedChildRunDraft` (`:1295`)                                 | self-contained staging                                                                 | P5 (24c): deleted                                                                                            |
| `WorkingFileManager.publishChildRun` non-joined branch (`:1667–1790`)                                                                                   | anchored self-contained file                                                           | P5 (24c): deleted; a launch without `definitionInputs` is refused                                            |
| `WorkingFileManager.readJoinedChild` (`:1081`, `joined.selfContained` `:1100`)                                                                          | falls back to the own file                                                             | P5 (24c): a legacy child fails the load (read-only)                                                          |
| `writeWorkingFileAtomicTo` (`:742`), `restoreRejectedDefinition`                                                                                        | a child path without `run.json` writes a self-contained file                           | P5 (24c): a child path must be joined, else `ChildRunStateMissingError`                                      |
| `ChildRunStore.readJoined` self-contained branch (`:698`), `isInlineWrapperOf` (`:990`)                                                                 | returns `selfContained`, `legacy` only for inline wrappers                             | P5 (24c): every self-contained child is `legacy` (§8); `isInlineWrapperOf` deleted                           |
| `ChildRunStore.isJoinedOrOwnFile` (`:412`) and its callers (`RunContinuationService.claimStepAtRun` `:715`, `OutputHistoryManager` token-totals repair) | self-contained fallback for writers                                                    | P5 (24c): deleted; writers take `isJoined`                                                                   |
| `ChildRunStore.readRunRuntime` (`:587`), `runExists` (`:962`), `readOwnFileOr` (`:913`)                                                                 | own-file reads                                                                         | kept for legacy display only (§8)                                                                            |
| `ChildRunStore.settledState`                                                                                                                            | `trusted && !selfContained` selects positional state                                   | P5 (24c): use trusted joined state; legacy remains display-only                                              |
| `WorkflowInstance` direct continuation (`:3507`)                                                                                                        | falls back to the addressed own file if no joined state path exists                    | P5 (24c): refuse legacy continuation, remove own-file fallback                                               |
| `ChildRunStateFile.runWriteLockPath`, `joinedChildStatePathForWrite`                                                                                    | fall back to the own working file when no joined state exists                          | P5 (24c): remove child own-file write fallbacks                                                              |
| `OutputHistoryManager` token-totals repair                                                                                                              | `isJoinedOrOwnFile` admits own-file repair                                             | P5 (24c): repair joined children only                                                                        |
| `InlineProjectionResolution.stepKindToken`                                                                                                              | identifies file steps by their path for projection resolution                          | P5 (24a): account for snapshot-backed file frames                                                            |
| `rebuildChildChain` (`:278`)                                                                                                                            | a file wrapper ends the chain (orphan)                                                 | P5 (23b2): file levels rebuild from the snapshot (§4.2)                                                      |
| `ChildDefinitionTransaction.mutate` (`:500`), `assertOnlyAddressedBodyChanged` (`:868`), `replaceWrapperChain` (`:992`)                                 | refuses any non-joined level; bodies are `wrapper.workflow`                            | P5 (23b1/23b2): body accessor, file-root validation (§5)                                                     |
| `ChildDefinitionTransaction` step 6, `inlineWorkflowIssues` (`:702`; `PromptFileParser.ts:431`)                                                         | returns early for a string `workflow`                                                  | P5 (23a/23b2): validates `resolvedWorkflow.definition` (§2.6)                                                |
| `ChildRunDirectAction`: `ownExecutionOf`, `OWN_EXECUTION_ACTIONS`, `assertChildRunActionAllowed`, `assertChildRunContinuable`                           | self-contained children need the own-execution brand; `selfContained` refused          | P5 (24c): brand deleted; legacy refused with its message                                                     |
| `RunContinuationService.readContinuationTarget` (`:1021`), `assertDefinitionActionAllowed`                                                              | `!joined.selfContained`                                                                | P5 (24c): legacy refused, everything else joined                                                             |
| `mcp-server.ts` `ownExecutionOf` (`:3135`)                                                                                                              | brands the attached child address                                                      | P5 (24c): plain child address (a joined own execution is already allowed)                                    |
| `WorkflowOrchestrator` `readJoinedChild` port (`:607`)                                                                                                  | `trusted && !selfContained`                                                            | P5 (24c): `trusted && !legacy`                                                                               |
| `ChildRunRowReader` "+N follow-ups" (`:375`)                                                                                                            | `!joined.selfContained`                                                                | P5 (24c): `!joined.legacy`                                                                                   |
| `ActiveDescendantScanner.readStatus`/`scanDescendants` (`:62–105`)                                                                                      | reads a self-contained child's own file                                                | P5 (24c): a child without `run.json` is never active (§8)                                                    |
| `WorkflowLineageRepository.isReferencedAsPriorContext` (`:1226–1250`)                                                                                   | pushes self-contained child files                                                      | P5 (24c): joined only; snapshots are in the root file it already reads (§7.6)                                |
| `RunBundleExporter.writeChildRuns` (`:672`), `RunBundleChildImporter`, `RunBundleReader` (`:78`)                                                        | self-contained children export and import a `RUNTIME` entry                            | P5 (24c): joined only; a legacy child is skipped with a warning                                              |
| `RunDefinitionAnchor.anchorUnrecordedHistory` (`:603`), `WorkflowLockManager.stopInterruptedRunFile` walk                                               | anchors and settles self-contained child files                                         | P5 (24c): child files skipped (legacy is display-only)                                                       |
| `InlineProjection.resolveInlineWrapper` (`:155`), `resolveInlinePath` (`:176`), `replaceInlineWrapper` (`:193`)                                         | inline wrappers only; "Cannot descend into a file-backed workflow"                     | P5 (23b1): body accessor (§4.1)                                                                              |
| `InlineChainMaterializer.materializeInlineChain` (`:48`)                                                                                                | inline levels only                                                                     | P5 (24a): file levels with file rules and their own reference base (§7.2)                                    |
| `InlineProjectionService.open`/`loadSession` (`:1550`)/`loadRunSession` (`:1611`)/`isFileWorkflowStep`, `frameReadOnlyState`                            | a file level loads only in run mode, read-only (`fileChild`)                           | P5 (24a): definition mode from the snapshot; run mode joined and editable (§7.1)                             |
| `InlineTestRunLauncher.launch` (`:187`), `planTestRunPlacement` (`:303`)                                                                                | inline chain only                                                                      | P5 (24a): file levels (§7.2)                                                                                 |
| `InlineEditInNewRun.locateFileChild` (`:88`)                                                                                                            | a file step opens the new run with the step selected                                   | unchanged (§7.1)                                                                                             |
| `ExecutionPreviewService.buildSubWorkflowStepPreview` (`:1052`)                                                                                         | a file step is one **Runs** entry, never read                                          | unchanged (§7.3)                                                                                             |
| `WorkflowStepSanitizer.stripStepRuntime` (`:133`), `withoutInlineRuntime` (`:118`), `stripInlineDefinitionRuntime`                                      | strip `_runtime` only                                                                  | P5 (23a): also strip `resolvedWorkflow` at every depth (§2.6)                                                |
| `InlineWorkflowDefinitionWalker.walkNestedDefinition` (`:97`)                                                                                           | descends only into an object `workflow`                                                | P5 (23a): also into `resolvedWorkflow.definition`, as an opt-in `SNAPSHOT` boundary (§2.6)                   |
| webview `useSubWorkflowStepCard` (`:107`), `subWorkflowDisplay.ts`, `SubWorkflowStepFields.tsx` (`:450`)                                                | file steps show the path only                                                          | P5 (24b): step count and source-changed marker from the snapshot (§7.1)                                      |
| `ParallelGroupPreflight.subWorkflowStepWorktreePlan` (`:267`)                                                                                           | no plan for an unparsed file child                                                     | P5 (23d1): remove `source.parsed`; plan from the preflight snapshot (§3.2)                                   |

### 1.3 Findings

- **The parse is not storable as it is.** `parseSubWorkflowChild` holds a flat `ParsedPromptFile`:
  `steps` plus `parallelGroups` whose ids `normalizeParallelGroupTopology` minted as **random
  UUIDs**, positional step ids from `withPositionalStepIds`, and `warnings`. Recorded verbatim, it
  would give every build different group ids and would need its own projection, id fill and
  transform code. It has to be converted to a stored form first (§2.3).
- **The normalizer drops trusted roots.** `normalizeInlineWorkflowDefinition` never carries
  `trustedExternalRoots` (`NEVER_CARRIED_ROOT_KEYS`, `src/core/InlineWorkflowNormalizer.ts`),
  because an inline root never supplies trust. A file child keeps its own (the spec's "file
  rules"), so the builder must re-apply it for a file body (§4.3).
- **Validation skips file wrappers.** `inlineForbiddenKeyIssues` (`PromptFileParser.ts:192`) and
  `inlineWorkflowIssues` return no issues for a string `workflow`. The transaction's step 6
  therefore validates nothing when the addressed level is a file child (§5).
- **Every authored exit strips `_runtime` only.** Save and the bundle `DEFINITION` entry use
  allow-lists (`buildAuthoredWorkflow`, `copyAuthoredInlineDefinition`), so an unknown sibling key
  such as `resolvedWorkflow` is already dropped there. `seedNewRun` (`stripStepRuntime`,
  `WorkingFileManager.ts:2080`), timeline snapshots (`buildDefinitionSnapshot`), clipboard copies
  and Extract (`toAuthoredInlineDefinition` → `stripInlineDefinitionRuntime`,
  `InlineWorkflowExtract.ts:449`) remove only `_runtime`, so they would **keep** it (§2.6).
- **A snapshot record changes a started step's definition.** The wrapper that records a snapshot
  is the step being dispatched. Phase 4's started-step guards (`assertEditableDuringExecution` in
  the root queue, `assertExecutedChildStepsUnchanged` in the transaction) refuse any change to it,
  so the record needs its own narrowly guarded write (§3.3).
- **The child timeline would churn.** A joined child's `run.json` `definitionHash`
  (`childRunStateOf`, `ChildRunStateFile.ts:49`) is `runDefinitionHashOf` its built definition,
  which includes every nested wrapper's keys. A snapshot recorded for a grandchild would move the
  child's `timelineRevision` and commit a full child snapshot whose content (stripped by
  `buildDefinitionSnapshot`) is unchanged (§4.5).
- **Contradiction: "Dry Run before launch still reads the file."** It does not, and never did:
  `buildSubWorkflowStepPreview` (`ExecutionPreviewService.ts:1052`) renders a file step as one
  **Runs** _file_ entry with no read, and `docs/guide/dry-run.md` ("Workflow steps") documents
  that (§7.3).
- **Contradiction: "per pass".** The spec records the snapshot "per pass and per member like other
  launch data". All passes of an inline `finalStep` share one body, and Nathan confirmed (Q5,
  2026-12-03) that a `finalStep` child's own appends persist into every later pass. A snapshot per
  pass would make a file `finalStep` the one place where they do not (§2.5).
- **Contradiction: "Re-run and New Run (Don't Start) of the parent carry it."** "The model" item 1
  says this of child follow-ups in general; "File children" says `seedNewRun` strips the snapshot
  "so every new parent run reads the file again". Both cannot hold for a file child. The
  file-children section wins: a file child's follow-ups are run-local (§2.5, §11 PQ2).

## 2. The snapshot

### 2.1 Shape

```ts
// src/types/CtrlYokeTypes.ts
/** A file child's definition as its parent run recorded it (run files only). */
export interface ResolvedWorkflowSnapshot {
  /**
   * The file's definition in the inline-body (queue) shape, with stable inline
   * ids at every depth and the file-only root keys (§2.3).
   */
  readonly definition: ResolvedWorkflowDefinition;
  /** The absolute path the launch read, as `childRun.resolvedWorkflowPath` records it (§3.6). */
  readonly sourcePath: string;
  /** sha256 (hex) of the bytes read. The parse is of the same bytes (§3.1). */
  readonly sourceHash: string;
  /** When the file was read (epoch ms). */
  readonly loadedAt: number;
}
/** An authored queue definition plus the root keys a file keeps and an inline body may not. */
export type ResolvedWorkflowDefinition = MultiStepInlineDefinition & {
  readonly trustedExternalRoots?: string[] | null;
};
export interface SubWorkflowStep {
  // …
  /** Run files only: the snapshot of the file `workflow` names (never on an inline wrapper). */
  resolvedWorkflow?: ResolvedWorkflowSnapshot;
}
```

`resolvedWorkflow` is present only on a wrapper whose `workflow` is a string.

### 2.2 Where it lives (**Decision**)

On the wrapper step, as a sibling of `workflow`, wherever that step is:

| Wrapper                                    | Snapshot at                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| A root queue step, member or `finalStep`   | `steps[i].resolvedWorkflow` / `finalStep.resolvedWorkflow` in the root   |
| A step inside a joined inline child        | the wrapper step inside that child's body, inside its ancestors' bodies  |
| A step inside a file child (a nested file) | the wrapper step inside the file child's `resolvedWorkflow.definition`   |
| Any depth                                  | alternating `workflow` objects and `resolvedWorkflow.definition` objects |

So the root run file is the one home of every definition in the tree, which is the spec's model
item 1 ("a nested child's definition is a wrapper nested inside its ancestors' wrappers"). The
level-_k_ wrapper of any chain is found by walking bodies; the transaction writes one file.

Alternatives, rejected:

- **The child's launch record** (the phase 4 note's original proposal; not applied by the round 14
  Decision). The record is immutable and anchored by `launchContextHash`, so a follow-up could not
  change it. It is also per attempt and per pass: attempts and passes would stop sharing one body,
  contradicting the round 19 Decision and Q5.
- **A definition file in the child directory** (for example `children/<seg>/definition.json`). A
  second definition home is what the redesign removes: it needs its own lock in the order (root,
  then definition file, then `run.json`), its own anchor, its own seeding rule, and a copy per
  attempt or a "first attempt owns it" rule that deleting attempt 1 breaks.
- **Replacing `workflow` with the object in run files** (moving the path to
  `resolvedWorkflow.sourcePath`). Every authored exit would have to swap the path back, and a
  missed one silently turns a file reference into an inline definition in the user's file. It also
  flips `typeof workflow === "string"` for every reader (§1.2 lists 40 such branches), and with it
  inheritance: an inline wrapper inherits the parent's root, a file one must not.

**Why not `_runtime`.** The anchor (`extractRunDefinition`/`definitionStep`,
`src/utils/RunDefinitionAnchor.ts:193–232`) drops a top-level step's `_runtime` except its
`stepId`, so a snapshot under `_runtime` would be unanchored, and `PromptQueue.mergeDiskSteps`
takes `_runtime` from memory, so the next runtime flush of a queue that never adopted it would
erase it. As a sibling key it is anchored like any definition field. Ordinary merged flushes take disk definitions; since 22-fix1, even a `skipMerge` runtime/property flush merges them when the queue revision lags disk. A checked definition mutation instead rejects a stale base. The recorder relies on this revision-aware merge, including in the CLI without a registry, not on every flush unconditionally reading definitions from disk.

### 2.3 Stored form (**Decision**)

The snapshot's `definition` is the file **in the inline-body shape**: always the queue form
(`steps` with `parallel:` items, `finalStep`, root keys), never the shorthand, plus the root keys a
file may have and an inline body may not: `trustedExternalRoots`. `name` is allowed in both.
`$schema`, `schemaVersion` and `_templateMeta` are not stored: the parse already migrated the file
to the current format (`FormatMigrations`), so the snapshot is in the run file's format.

The conversion, `snapshotDefinitionOf(parsed)` (new, Node-free,
`src/core/ResolvedWorkflowSnapshot.ts`): `buildAuthoredWorkflow(parsed, parsed.name)` (the Save
conversion: allow-listed fields, parallel groups folded back into `parallel:` items), minus
`schemaVersion`, then `withInlineDefinitionIdentities`. Why this form:

- Every inline helper already works on it: `projectInlineDefinition`, `toRunInlineDefinition`,
  `replaceInlineWrapper`, `withInlineIdentities`, `inlineIdAllocator`, `joinedViewOf` and the
  extracted transforms. The transaction's commit path (`toRunInlineDefinition(newProjection,
oldBody)`) then needs no file-specific code; only where the body sits differs (§4.1).
- It is format-independent: a `.prompt.md`, YAML or JSON file all store the same shape, so no
  later read needs the file's format or a parser.
- It is the authored content, unsubstituted, as an inline body is; the child substitutes its own
  `{{vars}}` once, at its run start.

What the parse does beyond the stored content stays at the read: schema warnings are reported as
today, a newer `schemaVersion` refuses the launch (`lastNewerSchemaError`), and invalid content
fails the step's start. A `prompt:` file reference, a script path or an `@` reference stays a path;
it resolves at execution against `sourcePath`'s directory (§3.6), exactly as a top-level run of the
file resolves it against the file. The snapshot is therefore the file's definition, not a hermetic
copy of everything it touches; that is the same contract a top-level run has with its own file.

### 2.4 Ids and segments

- **Ids are stable inline ids, in the snapshot's own namespace.** `snapshotDefinitionOf` fills
  them (`p<n>`, `p<n>.<m>`, `inline-<k>`) at the read, and the anchored writers' `withInlineIdentities`
  fill (phase 4 note §2.3) also reaches snapshots, because the walker visits them (§2.6). A snapshot
  is one namespace, like each inline body; an inline body nested in a snapshot and a snapshot
  nested in an inline body each have their own.
- **Group ids are `inline-<k>`**, never the parse's UUIDs, so a projection and a build of the same
  snapshot agree, as phase 4 made them agree for inline bodies.
- **Segments.** A level-1 file child keeps the 12-hex segment of its root step's UUID. A deeper
  file child, and any child below a file child, uses its launching step's stable id in its
  container's body (`p3`), as deeper inline levels do. A `finalStep` file child is `final-<pass>`.
  `rebuildChildChain` finds each level's wrapper in the level above's built definition by stable id
  (§4.2), so a grandchild segment stays valid while follow-ups change the file child.
- **Positional ids are unchanged for an unedited file.** Today's self-contained file child gets
  `withPositionalStepIds` (`WorkflowInstance.loadPromptFile`), so a file whose snapshot has never
  been edited gets the same step ids it gets today; only its group ids change (UUID → `inline-<k>`).
- **Ids are never reused within a snapshot's life** for the same reason as phase 4 §2.3: only a
  pending step can be removed, and a pending step has no runtime and no `children/<id>/` directory.

### 2.5 Lifetime (**Decision**)

| Event                                                                                                                                     | Snapshot                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| First launch of the wrapper in this run (sequential dispatch, group preflight, first `finalStep` pass)                                    | read, validated and recorded (§3.3)                                                                 |
| Any later launch of the same wrapper in this run: D6 continue, a new attempt (rewind, missing record, relaunch), a later `finalStep` pass | reused as it stands, follow-ups included; the file is not read                                      |
| A follow-up, edit, remove, reorder or undo through the child (any attempt or pass)                                                        | changes `definition` through the transaction (§5); `sourcePath`, `sourceHash`, `loadedAt` unchanged |
| An edit of the wrapper that changes its `workflow` value (or makes it inline)                                                             | dropped (the carry rule, §2.6); the next launch reads the new file                                  |
| An edit of the wrapper that keeps its `workflow` value (name, `onFail`, …)                                                                | kept                                                                                                |
| Seeding: Re-run, New Run (Don't Start), Edit in a new run, a schedule                                                                     | stripped (§2.6); the new run reads the file at its own launch                                       |
| Save, Save As, Extract to file…, bundle `DEFINITION`, template save, clipboard copy                                                       | stripped                                                                                            |

Why one snapshot per wrapper, shared by attempts and passes:

- **It is how a top-level workflow treats its own file.** A top-level workflow is a copy of its file
  taken when it was loaded; continuing, rewinding or extending a run never re-reads the file, and
  even Re-run seeds from the run, not the file (`dev/backlog/SYNC_WITH_FILE_PLAN.md` adds an
  explicit **Sync with file** for that). A file child behaves the same within its parent run, and is
  fresher across runs: every new parent run reads the file again (spec).
- **Follow-ups are never silently lost.** A re-read on a later attempt or pass would replace the
  steps a user or the child's own agent added.
- **Q5 and the round 19 Decision.** Passes of a `finalStep` and attempts of a segment already share
  one body for inline children, and the transaction's sibling union (round 20) guards exactly that
  sharing. A file `finalStep` that re-read the file each pass would be the one exception to Q5.
  Hence the spec's "per pass" is replaced by "per wrapper, shared by its passes and attempts" (§13).
- **One body per inline path.** The INLINE view address's `finalStep` segment names no pass (the
  pass is a `levels` selection), so a definition-mode frame needs one body to show.

**Per member** needs no rule: each parallel member is its own step with its own `workflow`, so it
gets its own snapshot even when two members name the same file.

**Behaviour change from today (phases 2–4):** a rewind ("continue from step N" to or before the
wrapper) relaunches from the recorded snapshot, where today it re-reads the file. A user who fixed
the file and rewinds gets the old definition; the source-changed notice (§6) says so and points at
**Re-run** (or **Sync with file**, when Sync with file supports file children (PQ1)).

### 2.6 Run-file only

**Schema.** `subWorkflowStep` (`schemas/workflow-schema.json:1067`) gains `resolvedWorkflow`
(`workflowStep` is closed, `unevaluatedProperties: false`, so it must be declared), described as
written by ctrlyoke in run files only, and a new `$defs/resolvedWorkflowDefinition`: the
`inlineWorkflowDefinition` multi-step arm plus `trustedExternalRoots`, with the same `not`
clauses for `$schema`, `schemaVersion`, `_templateMeta`, `parallelGroups`, `startedAt`,
`definitionRevision` and root `_runtime`. (Round 24: an authored empty `parallelGroups: []` is the one exception the parser
accepts, so a file's explicit empty topology rebuilds unchanged; non-empty groups stay forbidden.) If the generated outline or descriptions
(`WorkflowSchemaOutline.ts`, `SchemaDescriptions.ts`, `docs/reference/workflow-schema.md`)
become unreasonable through the extra recursion, 23a falls back to
`definition: { "type": "object" }` with the parser as the only validator, and says so in the
description.

**The walker.** `INLINE_BOUNDARY_KINDS` (`src/utils/InlineWorkflowDefinitionWalker.ts`) gains
`SNAPSHOT`. Descent into `resolvedWorkflow.definition` is explicitly opt-in per caller; a
snapshot is a separate file reference base. The walker’s own `stripInlineDefinitionRuntime`
removes the snapshot at its wrapper and need not enter the discarded body.

| Walker caller                                                                                       | Descend into `SNAPSHOT`?                                                                                         |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `InlineIdentity`                                                                                    | Yes: fill and read stable ids in each snapshot namespace.                                                        |
| `PromptFileParser`                                                                                  | Yes in run-file validation, using file-root rules; authored validation refuses the wrapper field before descent. |
| `WorkflowStepSanitizer` and walker `stripInlineDefinitionRuntime` (also used by `InlineProjection`) | No: strip the entire snapshot at the wrapper, including nested content.                                          |
| `WorkflowStepPathRebaser`                                                                           | No: never rebase snapshot paths against the parent directory.                                                    |
| `WorkflowBundleAnalyzer`                                                                            | No: never collect snapshot `@` references against the parent directory.                                          |

New callers choose explicitly too; tests pin each choice, including a nested snapshot with relative
paths and references. The walker visits snapshot boundaries only when requested.

**Validation.**

- `inlineForbiddenKeyIssues` refuses `resolvedWorkflow` at any depth unless `runFile` is set,
  with "`resolvedWorkflow` is written by ctrlyoke in run files only". Check the wrapper’s own field before the existing early return for a string `workflow`; test a top-level file step in an authored file and through MCP `append_step`. Every authored input
  (file loads, MCP `append_step`/`edit_step` arguments, queueing a workflow, the step editor's
  authored checks) stays strict, so an authored file cannot carry a snapshot.
- In run-file mode it validates a `SNAPSHOT` boundary like an inline definition root, with
  `trustedExternalRoots` allowed, and requires `resolvedWorkflow` only on a string `workflow`.
- `inlineWorkflowIssues` validates `resolvedWorkflow.definition` (as a workflow of its own: steps,
  groups, `finalStep`, nested inline bodies) when present, so the transaction's step 6 checks a
  file child's new body (§5).
- Run-file mode is set exactly where phase 4 sets it (the path-derived working-file text path,
  `PromptFileLoader.reloadFromWorkingFile`, child and Test-run memory loads).

**Stripped at every exit.** One helper, `stripRunOnlyStepContent`, removes `_runtime` and
`resolvedWorkflow` from a step and from every boundary inside it; `stripStepRuntime`,
`withoutInlineRuntime` and `stripInlineDefinitionRuntime` call it, so:

| Exit                                                            | Through                                                                     | Today                        |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------- |
| Save, Save As, template save, bundle `DEFINITION`               | `buildAuthoredWorkflow` → `copyAuthoredStepFields` allow-list               | already dropped (not listed) |
| `seedNewRun` (Re-run, New Run (Don't Start), Edit in a new run) | `stripStepRuntime` (`WorkingFileManager.ts:2080`, `:2088`)                  | **kept** → strip             |
| Extract to file…                                                | `toAuthoredInlineDefinition` → `stripInlineDefinitionRuntime`               | **kept** (nested) → strip    |
| Timeline snapshots (`initialDefinition`, revisions)             | `buildDefinitionSnapshot` → `stripStepRuntime`                              | **kept** → strip (§4.5)      |
| Clipboard copy of steps                                         | `stripStepRuntime`                                                          | **kept** → strip             |
| Definition-mode commits of an unstarted inline wrapper          | `replaceInlineWrapper` → `toAuthoredInlineDefinition` (then the carry rule) | **kept** (nested) → carry    |

The bundle `RUNTIME` entry is the raw root run file, so an exported run keeps its snapshots (§7.6).

**Never taken from a client (the carry rule).** The dashboard receives the run file, snapshot
included, and its step editor round-trips steps. A client must not be able to choose the
definition a file child runs under the file's trust identity, and a client edit must not lose a
snapshot either. So every write that takes a step or body from a client drops any
`resolvedWorkflow` it supplied and **carries** the one on disk, by stable id, onto the new step
when its `workflow` value is unchanged:

- `carryResolvedWorkflow(previous, next)` for one step, and `carryResolvedWorkflows(oldBody,
newBody)` for a body (walking `newBody`'s file wrappers and matching `oldBody`'s by stable id),
  in the new `ResolvedWorkflowSnapshot.ts`.
- Callers: `PromptQueue`'s step replacement paths (`updatePrompt` ~`:3241`, `replaceStep`
  ~`:3423`, `replaceStepById`, which rebuild a step from the client's), RCS `transformEdit`,
  `transformUndoRedo`, the `finalStep` edits (`buildMergedFinalStepEdit` in
  `WorkflowStepSanitizer.ts`, used by RCS `transformFinalStep` and
  `WorkflowInstance.updateFinalStepInQueue`; its merge spreads the existing step, so without the
  carry it would keep a stale snapshot across a path change and accept a client-supplied nested
  one), and the definition-mode inline commit (`WorkflowOrchestrator.commitInlineWrapper`).
- **Correction (round 22 review):** the committed level does _not_ round-trip ids. The session
  builds `authored` with `toAuthoredInlineDefinition`, which strips ids (and snapshots);
  `keepIdentities` only keeps the levels between the root and the committed one. So the commit must
  re-key the committed body's steps against the existing body (the writer's id-assignment rule)
  before `carryResolvedWorkflows`, or a file wrapper directly in the committed body loses its
  snapshot. Fixed in 23-fix1, ahead of 23b1.
- A snapshot on a step that is no longer a workflow step is dropped (the carry applies to every
  step kind, not only wrappers).
- `resolvedWorkflow` must never join `SUB_WORKFLOW_STEP_COPY_FIELDS`: that list is spread into
  `AUTHORED_STEP_FIELDS`, so Save would start writing snapshots. 23b1 carries it through
  `buildSubWorkflowStepFromSource` explicitly instead.
- The transaction's transforms see the snapshot as part of the step (`definitionOf` keeps every
  non-`_runtime` key), so an append or reorder keeps it without the helper.

### 2.7 Anchoring and integrity

`resolvedWorkflow` is part of the root run file's anchored definition at any depth (a top-level
step keeps everything but `_runtime`; nested content is hashed whole). An outside edit of a
snapshot makes the root `CHANGED_OUTSIDE`, so every child under it reads `trusted: false` and the
existing restore flow on the root puts it back. A joined child's `launchContextHash` protects its
launch record, which now also names the snapshot it was built from (§4.3).

## 3. One launch path

### 3.1 Sequential dispatch

`prepareSubWorkflowLaunch` for a file wrapper:

1. **Read the wrapper as the root run file holds it** (`ChildRunStore` chain read for a joined
   parent, the root file for a root parent). The dispatching queue's memory can lag a snapshot
   another launch or process recorded; disk is authoritative, as phase 4 note §4.4 item 3 requires
   for every launch.
2. **Snapshot present** (and the `workflow` value is the one being dispatched): use it. The file is
   not resolved or read. The cycle check (D10) uses `sourcePath`.
3. **No snapshot:** resolve the path (`resolveSubWorkflowReference`, as today), check the cycle,
   read the bytes **once**, hash them, parse those bytes (the parser's content entry point, added
   if missing, so the hash and the parse cannot disagree), validate (`validateWorkflowSteps`, as
   `parseSubWorkflowChild` does), apply test isolation to the plan only, and convert
   (`snapshotDefinitionOf`). Then `ChildSnapshotRecorder.record` (§3.3). First writer wins: if
   another launch recorded one meanwhile, that one is used and this parse is discarded.
4. Build the seed: `{ wrapper: { ...authoredStep, resolvedWorkflow }, displayName, source: FILE }`
   (§3.4), and the worktree plan from the snapshot's root `worktree`
   (`classifySubWorkflowWorktree`), so a sequential file child now has a plan before launch too.

Parse and read happen outside every lock; only the record takes locks.

### 3.2 Group preflight

The spec: "Group preflight's existing parse (`request.source.parsed`) becomes the snapshot."
Precisely: `prepareParallelSubWorkflowMember` runs §3.1 steps 1–4 for each file member without
recording, and the group records every new snapshot in **one** `ChildSnapshotRecorder.record`
call before fan-out (after `prepareParentCheckoutForGroup`'s D4c check, which already runs on the
plans). One root revision bump per group instead of one per member.

- A member then launches from its snapshot, whenever it is admitted. A file edited while a member
  waits behind `queue.maxParallelSteps` is **not** read again: `hasSubWorkflowChildChanged`,
  `ParsedSubWorkflowFile`, the content comparison and the `fingerprint` re-preparation of a
  changed file are deleted (the fingerprint of the authored `workflow` value stays, for an edited
  wrapper). This is a behaviour change from today, accepted: the group was preflighted and its
  D4c check made against one definition per member, and a run uses one definition.
- A member that never starts (fail-fast, a stop) keeps its snapshot; a continue reuses it.
- A late joiner (`parallelWithCurrent` promotion, an MCP join) takes the sequential path (§3.1).

### 3.3 The recorder (**Decision**)

```ts
// src/core/orchestration/ChildSnapshotRecorder.ts (Node-only, vscode-free)
export class ChildSnapshotRecorder {
  /** Record snapshots on wrappers of `parent` that have none; returns each wrapper's snapshot. */
  static record(
    stateRoot: string,
    parent: RunAddress, // the launching run: a root, or a joined child
    entries: readonly {
      selector: { stepId: string } | { finalStep: true };
      workflowRef: string; // the wrapper's `workflow` value the caller resolved
      snapshot: ResolvedWorkflowSnapshot;
    }[]
  ): Promise<ResolvedWorkflowSnapshot[]>;
}
```

- **Locks:** root descriptor, then root run file. Nothing else: the record writes only the root
  file. This is a prefix of `ChildDefinitionTransaction`'s order (root descriptor, root run file,
  child `run.json`, sibling `run.json`s), so the two serialize on the root file and never wait on
  each other crosswise. `promoteChildRun`'s publish takes the root run file and then the segment
  lock, never the descriptor, so it adds no edge. A runtime flush takes one lock. No cycle.
- **Read under the locks:** the root file, verified (an untrusted root refuses); for a child
  parent, its launch chain (strict) and `rebuildChildChain` to find the container body. A
  pending rewind on the root descriptor refuses.
- **Per entry:** the wrapper must exist, be a file wrapper, and still hold `workflowRef` (else
  "the step changed since it was dispatched", which fails that step's start). A wrapper that
  already has a snapshot returns it unchanged (first writer wins).
- **Guard: `assertOnlySnapshotsAdded(before, after, paths)`:** the new root equals the old one
  except that each named wrapper gained `resolvedWorkflow`. This is the started-step exception the
  record needs (§1.3), and it is narrower than the transaction's: nothing else may change, at any
  depth.
- **Write:** through the anchored writer with `definitionRevision + 1`, the root `_runtime` and
  every step's `_runtime` copied from the disk read (as the transaction does).
- **Nudges:** the transaction's commit listeners (`ChildDefinitionTransaction.onDidCommit`), so a
  live joined parent child adopts the change (`mergeStepsFromDisk`) at once. Widen the commit event address from `ChildRunAddress` to `RunAddress` so a root parent can be signalled too; existing listeners filter child addresses as needed. This reuses the established notification path. A root flush preserves the record via the revision-aware merge in 22-fix1, independent of a nudge or registry; a stale checked edit is refused.

Why a separate write and not the dispatching queue's own mutation: the wrapper is the running
step, which `assertEditableDuringExecution` refuses, and for a joined parent the definition is not
the queue's to write (phase 4 §6.1: "The root's own live instance is never used for the write").
Why not inside `promoteChildRun`: the publish runs when the child starts, long after group
preflight, and it does not take the descriptor lock that serializes definition writes with
rewinds.

**Root revision.** Each record bumps the root's revision. Like an MCP append, it refuses (and
resyncs) a root definition edit made against the older revision, and the root's timeline commits a
definition snapshot before its next output. That snapshot's content is unchanged (§4.5), so the
cost is one event per file launch (one per group). Accepted; see Risks.

### 3.4 Load and publish

- `SubWorkflowLaunchRequest.source` becomes one shape:
  `{ kind, displayName, definitionSeed, referenceBase }`. `definitionSeed` is required;
  `referenceBase` is the `InlineParentDefinition` the child resolves references and trust from:
  the parent's for an inline child (as today), `{ sourceDefinitionPath: sourcePath,
trustIdentityPath: sourcePath, sourceCheckoutRoot: <parent execution checkout> }` for a file
  child (the values `buildLaunchContext` already records for it). The materialized `definition`
  an inline source carries today is unused by a joined launch and goes.
- `ChildDefinitionSeed` gains `source: SUB_WORKFLOW_SOURCE_KINDS` and makes `inherited` optional
  (absent for a file seed).
- `SubWorkflowLauncher.startChild` calls `loadFromMemoryOrThrow` with `{ definitionSeed,
launchContext, parentRun, … }` for both kinds (its `promptFile` argument is unused by a seeded
  launch and can go); the FILE branch (`:299`) goes. The resume branch (`:275`) always binds at the
  root revision.
- `WorkflowInstance.loadJoinedChildLaunch` for a file seed calls `setSourceDefinition(sourcePath,
sourcePath)` (its own source and trust identity) instead of keeping the inherited parent
  definition, then `buildChildLaunch` as today. Today the loader receives `inheritedParentDefinition?.sourceDefinitionPath` and `currentPromptFile.filePath` is `displayName`; for a file seed pass `sourcePath` to the loader, set `currentPromptFile.filePath` to it, and set `this.filePath` to it. A restored child takes both from its recorded
  launch context, unchanged (`WorkflowInstance.ts:7816`).
- `promoteChildRun` is unchanged: it rebuilds from the root file under the root file lock, finds
  the snapshot through the body accessor, and adopts the root's build if it differs. A launch whose
  wrapper has no snapshot at publish (a record that never landed) is refused ("the file child's
  definition is missing from the parent run"), which fails the step's start.

### 3.5 File rules

The builder's file branch (§4.3) implements the spec's "file rules": no `layerInlineRoot`; the
snapshot's own execution keys, `vars`, `conditions`, `worktreePresets`, `maxSteps`,
`priorContext`, `sessionId`/`resumeSession` and `trustedExternalRoots`; the host's variable
overrides on top (the CLI's `--var` reaches file children today through `mergeCliVarsIntoWorkflow`,
D11, with the same overlay: `{ ...vars, ...hostVars }` and `cliVarNames`); settings defaults
recorded at launch, overwriting their keys. The display name is the file's `name`, else its file
name's stem, as `PromptFileLoader` names a file child today.

### 3.6 Relative paths, frames and cycles

- `sourcePath` is the path the launch resolved and read, in the launching run's execution checkout,
  the value `childRun.resolvedWorkflowPath` records today. It is what `sourceHash` hashes and the
  base the child's relative references resolve against (its launch context's
  `sourceDefinitionPath`), so a nested `workflow:` path inside the snapshot resolves against
  `sourcePath`'s directory, as it does today.
- Display-time consumers (the source-changed check, a Test run) read the file at `sourcePath`; when
  it is gone (a removed managed worktree), they map it to the root's source checkout with
  `mapExecutionPathToSourceCheckout` and the run's recorded checkout roots.
- D6's file comparison (`isSameSubWorkflowFile`) and the ancestor chain are unchanged; a reused
  snapshot contributes its `sourcePath`.
- `childRun.resolvedWorkflowPath` stays: it is the per-attempt fact D6 compares, while the snapshot
  is the wrapper's current body.

### 3.7 D6, resume and rewind

- D6 is unchanged: a recorded `COMPLETED` attempt settles, anything else continues, rebuilt from the
  snapshot as it stands (follow-ups included) and the attempt's recorded inputs.
- A legacy attempt (§8) launches a new attempt, which records a snapshot if the wrapper has none.
- A rewind relaunches from the snapshot (§2.5).
- A `finalStep` pass N + 1 reuses pass 1's snapshot; `childRunsByPass[pass]` is unchanged.

## 4. Rebuilding and the join

### 4.1 The body accessor

```ts
// src/core/InlineProjection.ts (Node-free, bundled by the dashboard)
export type WrapperBody =
  | { kind: "inline"; body: AuthoredInlineWorkflowDefinition }
  | {
      kind: "file";
      body: ResolvedWorkflowDefinition;
      snapshot: ResolvedWorkflowSnapshot;
    };
/** The definition a wrapper runs: its inline body, or its recorded snapshot; undefined for a file wrapper without one. */
export function wrapperBodyOf(
  step: WorkflowStep | undefined
): WrapperBody | undefined;
/** `step` with its body replaced, in the same place it was read from. */
export function withWrapperBody(
  step: SubWorkflowStep,
  body: object
): SubWorkflowStep;
```

`resolveInlineWrapper` becomes "the wrapper whose body exists" (inline, or file with a snapshot),
and `resolveInlinePath`, `replaceInlineWrapper` (which today throws "Cannot descend into a
file-backed workflow"), `materializeInlineChain`, `InlineProjectionService.loadSession`/
`reloadJoinedSession`/`isFileWorkflowStep`, `rebuildChildChain`, `replaceWrapperChain` and
`assertOnlyAddressedBodyChanged` read and write bodies only through these two functions.
`projectInlineDefinition` is unchanged: it projects either body kind.

### 4.2 `rebuildChildChain`

At level k, the wrapper is found in level k−1’s built definition. 23b1 must carry `resolvedWorkflow` through the fixed copy list of `buildSubWorkflowStepFromSource` in `WorkflowRootNormalization.ts`; otherwise a nested file wrapper loses its snapshot before this lookup. Carrying it preserves the existing lookup and normalized definition for all consumers. At each level:

- inline wrapper + inline record → build as today;
- file wrapper with a snapshot + file record whose `sourcePath` and `sourceHash` equal the
  snapshot's → build with the file branch;
- anything else (a file wrapper without a snapshot, a kind that differs from the record, a
  snapshot of another file or another read of it) → `undefined`: the child is **orphaned**
  (read-only, shown from its newest id-bearing timeline snapshot, phase 4 round 17 Decision). This
  is what happens to an attempt whose wrapper was switched to another file, or between inline and
  file, after it ran.

A follow-up changes the snapshot's `definition` but not `sourceHash`, so every attempt and pass
keeps rebuilding from the shared body.

### 4.3 The builder's file branch and the launch record

```ts
export interface ChildDefinitionInputs {
  readonly version: 1;
  readonly builderVersion: number;
  /** Absent: inline (every record written by phase 4). */
  readonly source?: typeof SUB_WORKFLOW_SOURCE_KINDS.FILE;
  /** Inline only: the parent root `layerInlineRoot` saw. */
  readonly inherited?: PromptFile;
  /** File only: which snapshot the record was built from (§4.2). */
  readonly snapshot?: {
    readonly sourcePath: string;
    readonly sourceHash: string;
  };
  readonly hostVars: Readonly<Record<string, string>>;
  readonly settingsDefaults: Readonly<Record<string, unknown>>;
  readonly displayName: string;
  /** sha256 of the body (inline `workflow` or `resolvedWorkflow.definition`), ids stripped. */
  readonly wrapperBodyHash: string;
  readonly builtDefinitionHash: string;
}
```

`buildSubWorkflowStepFromSource` carries `resolvedWorkflow` in 23b1 for both inline and file builds, so nested wrappers survive normalization (§4.2). `buildChildDefinition(wrapper, inputs, options)` for a file record:

1. `readInlineIdentities(snapshot.definition)`, `normalizeInlineWorkflowDefinition`,
   `applyInlineIdentities` (as inline);
2. re-apply the snapshot's `trustedExternalRoots` (the normalizer drops it, §1.3), and
   `vars = { ...vars, ...inputs.hostVars }`; no `layerInlineRoot`;
3. `name = inputs.displayName`, `withPositionalStepIds`, test isolation, topology and view-field
   normalization, then `Object.assign(root, inputs.settingsDefaults)` and the
   `settingsDefaultedKeys`/`cliVarNames` runtime, exactly as the inline branch.

**Decision:** `CHILD_DEFINITION_BUILDER_VERSION` stays 1. The inline branch's output does not
change, and the version exists to explain a built-hash mismatch on an unchanged body; a new branch
has no older output to compare with. `version: 1` of the record stays too: `source` and `snapshot`
are optional, and sub-workflows are unreleased.

### 4.4 Proof obligations (built == what today's loader loads)

The switch (23d1) replaces `loadPromptFile` for children, so the snapshot path must load what the
file path loads today. A **shadow test** in 23b1, kept as a unit suite after 23d1: for every file
fixture the two integration suites launch as a child (and the `src/test/fixtures` workflow
corpus), compare `buildChildDefinition` over `snapshotDefinitionOf(parse(file))` with today's
`parsePromptFile` → `prepareParsedWorkflow` → `withPositionalStepIds` result plus the same settings
defaults. Excluded: group ids (UUID vs `inline-<k>`), the snapshot's own `_runtime` ids, `name`
(a run file never stores it). Anything else that differs is a lossy conversion in
`buildAuthoredWorkflow`'s allow-lists and fails the test. Plus the phase 4 §4.4 unit cases, for
file levels: depth 3 alternating file/inline/file, a file `finalStep` at level 2, `--var`, partial
`toolPermissions`, `trustedExternalRoots: null` and a list, a test-isolated tree, an unedited
snapshot with a different builder version (warning only).

### 4.5 Timeline hash (**Decision**)

A child's `run.json` `definitionHash` (`childRunStateOf`) hashes its built definition **with
`resolvedWorkflow` removed at every depth** (`timelineDefinitionHashOf`): exactly the content its
timeline snapshot records, since `buildDefinitionSnapshot` strips it (§2.6). So:

- recording a grandchild's snapshot in a joined child's body does not move the child's
  `timelineRevision`, and `reconcileLaggingChild` does not mistake the record for a lagging child;
- a follow-up inside a file grandchild does not either: the child's own definition did not change,
  and the grandchild has its own timeline;
- a follow-up inside an **inline** grandchild still moves it, as in phase 4: its body is part of the
  child's snapshot content.

The built definition must first retain nested snapshots through the 23b1 normalization carry (§4.2); only this hash and timeline serialization strip them. Root and child timeline snapshots never carry snapshot content, which keeps them small; a file
child's own definition is in its own `initialDefinition` and revision snapshots.

## 5. Mutations: the transaction on file levels

**Lock order: unchanged.** Root descriptor, root run file, the child's `run.json`, then every
sibling attempt's or pass's `run.json` sorted by path (round 21 fix). The recorder takes a prefix
of it (§3.3). Nothing about a file child adds a file to lock: its definition is in the root.

**Guards and steps of `ChildDefinitionTransaction.mutate` for a chain with file levels:**

1. **Preflight:** "keeps its own definition" (a self-contained level) becomes "recorded before
   sub-workflow runs joined their parent run; read-only" (a legacy level, §8). Everything else is
   unchanged.
2. **Read:** `rebuildChildChain` with file levels (§4.2).
3. **`joinedViewOf(body, copy)`** takes the level's body from the accessor; for a file level the
   projection's root keys include the snapshot's `trustedExternalRoots`, which `projectionRootOf`
   carries into the new body unchanged.
4. **Transforms, the executed-step and started-position guards, the sibling union and
   `assertInlineIdsPreserved`:** unchanged. Attempts and passes of a file wrapper share one
   snapshot, so the round 19/20 union applies as is. The round 20 gap for cousins (a nested
   wrapper inside two attempts of an ancestor) extends to nested file wrappers; still recorded for
   the phase 6 audit.
5. **`assertOnlyAddressedBodyChanged`:** along the path, a file wrapper's "outside" is everything
   but `resolvedWorkflow.definition`: its `workflow` value and `resolvedWorkflow.sourcePath`,
   `sourceHash` and `loadedAt` must be unchanged.
6. **Validation:** `inlineWorkflowIssues` on the new level wrapper now validates
   `resolvedWorkflow.definition` in run-file mode with file-root rules (§2.6), plus `maxSteps`
   against the built root, as today.
7. **Commit:** `toRunInlineDefinition(newProjection, oldBody)` as today, written back with
   `withWrapperBody`; `replaceWrapperChain` descends through file bodies. `run.json`, the timeline
   and the nudges follow as today.

**Settings stay refused (phase 4 Q3).** The transforms change only steps, groups and `finalStep`; the root
keys of a file child's body, `trustedExternalRoots` included, never change through a run-mode
frame, CLI or MCP. That is what keeps a file child's trust approvals (keyed by its file's identity,
`ExternalRootsTrustStore`) meaning what the file asked for.

**Definition-mode frames of a file child** (an unstarted wrapper that has a snapshot, §7.1) commit
through the same path as an unstarted inline wrapper (`commitInlineWrapper` at the base, or the
transaction's definition-frame arm below a joined ancestor, phase 4 §6.3 last paragraph), with
`withWrapperBody` instead of `workflow`. Their properties panel may edit the snapshot's settings
like an inline body's, **except `trustedExternalRoots`, which is read-only** there (a change is
refused by the commit, not only hidden), for the trust reason above.

**The own-execution brand goes.** `ownExecutionOf`, `OwnChildRunAddress`, `OWN_EXECUTION_ACTIONS`
and the own-execution arm of `assertChildRunActionAllowed` only served self-contained children,
whose MCP edits changed their own copy. A file child's own agent now appends, edits, removes and
reorders through the transaction, like an inline child's. `ChildRunDirectActionError` stays for
what is still refused: Re-run of a child, a rewind inside a child (Q4), settings edits (Q3).

## 6. Source changes (`sourceHash` drift)

- **Detection, host-side, on display only.** `ResolvedWorkflowSourceCheck` (new, orchestration)
  answers `UNCHANGED | CHANGED | MISSING` (`RESOLVED_WORKFLOW_SOURCE_STATES`, new) for a snapshot:
  stat the file at `sourcePath` (or its source-checkout mapping, §3.6), hash it when the stat
  stamp is new, compare with `sourceHash`. Cached by `sourcePath` and stat stamp, so a parent with
  many file steps rereads only what changed. Nothing in execution consults it.
- **What the view shows.** On a file child's frame (definition or run mode) a banner: "This run
  uses its own copy of <file>, read <loadedAt>. The file has changed since; this run keeps its copy,
  and the next run of the workflow reads the file again." (or "…is no longer there; …"). On the
  wrapper's step row and summary card, a small "file changed" marker beside the step count. While
  the file is unchanged, only the copy notice of §7.1 shows.
- **No re-read within a run** (§2.5). **Re-run** and **New Run (Don't Start)** re-read by
  construction (seeding strips the snapshot). Whether a **Sync with file** for an unstarted file
  wrapper is deferred to Sync with file (PQ1).
- **CLI and MCP do not report it** (as "+N follow-ups", Q10 of phase 4): the dashboard is where a
  user decides whether to re-run. `history show --child` shows the child's definition, which is the
  snapshot.
- Protocol: the run view gains `resolvedWorkflowSources?: Record<stepKey, state>` for level-1
  wrappers, and `InlineProjectionViewFrame` gains `sourceState?` and `sourcePath?` (both additive).

## 7. Surfaces

### 7.1 Dashboard

- **Definition mode once a snapshot exists.** `loadSession` resolves the wrapper with the body
  accessor, so a file wrapper with a snapshot opens like an inline one: a definition-mode frame on
  an unstarted wrapper, editable under the existing rules (`wrapperReadOnlyState` at level 1, the
  joined-ancestor rule below). A file wrapper with no snapshot (any draft, any unstarted run: seeding
  strips it) still refuses to open, with `INLINE_FILE_CHILD_NOT_RUN_MESSAGE` reworded "This step has
  not read its file yet; open the file to edit it".
- **Run mode is joined.** `open` takes the joined session for file levels too (today only when
  `definitionLoaded`), so `isJoinedRunFrame` holds and the frame edits through the transaction:
  follow-up composer, step editing, undo, Continue and Stop, "+N follow-ups", exactly as phase 4
  §8.3. `fileChild` stays on the frame, now meaning "this level runs a workflow file", for the
  wording and the **Open file** link.
- **Wording for file frames.** A file child's follow-ups stay in this run (§2.5), so:
  - a copy notice on every file frame: "Changes here apply to this run's copy of <file>. The file is
    not changed, and the next run of the workflow reads it again." (with the source-changed variant,
    §6);
  - the "parent has continued" note (`PARENT_CONTINUED_NOTE`) gets a file variant: "The parent has
    continued past this step; this follow-up changes this run's copy of <file> only, not what the
    parent already used".
- **The wrapper's step row and summary card** show the snapshot's step count ("Runs <file> · 4
  steps") once one exists, counted like an inline body's (`InlineWorkflowSummary`), plus the
  source-changed marker. A file wrapper without a snapshot shows the path, as today.
- **Edit in a new run** on a file frame is unchanged (phase 3 §2.6): the new run is seeded without
  snapshots, so it opens with the file step selected and **Open file** (PQ4: no pre-read).
- **The properties panel** of a run-mode file frame is read-only (Q3), and of a definition-mode one
  editable except `trustedExternalRoots` (§5).

### 7.2 Test run

- **Target:** a Test run of a file frame runs the snapshot (spec). `materializeInlineChain` gains
  file levels: a file level is built with the file rules (§3.5) from its snapshot, not layered over
  the level above, and resets the chain's **reference base** to `{ sourceDefinitionPath:
sourcePath, trustIdentityPath: sourcePath, sourceCheckoutRoot }` (§3.6 mapping when the
  execution path is gone). Inline levels below it inherit from it, as at launch.
  `InlineTestRunLauncher` passes that reference base as the test's `parentDefinition`.
- **Placement** (`resolveChainTestRunPlacement`) is unchanged: the chain's ancestors are what a
  launch would layer the levels over, and a file child without `worktree` runs in its parent's
  checkout (D4a), as an inline one does.
- **Nested snapshots are kept.** A Test run's definition carries the snapshots its body holds for
  nested file wrappers, so it tests what this run's path would run (a follow-up in a file grandchild
  included). The Test-run memory load is already in run-file mode. This depends on 23b1 carrying nested snapshots through `buildSubWorkflowStepFromSource`; test a depth-2 inline → file chain as well as a nested file follow-up.
- **No snapshot, no Test run.** A file frame cannot open without one (§7.1). The docs' "A child that
  runs a workflow file has no Test run: open that file to run it on its own" becomes "…has a Test
  run once its parent run has read the file".
- **`$parent:` reads** at level 1 are served from the viewed run as for inline (`referenceParent`).

### 7.3 Dry Run (**Decision**)

Unchanged. A file step stays one **Runs** _file_ entry whether or not the run holds a snapshot, and
the file is not read. The child resolves its harness, model and settings defaults at its own
launch, so a preview of its steps would show values the child may not use; the snapshot itself is
visible in the child's own view. Expanding a snapshot-backed entry like an inline one is possible
later (the file-rules builder exists after 23b1) but nothing asks for it. The spec's "Dry Run
before launch still reads the file" is wrong today and stays wrong (§13).

### 7.4 CLI

- **No new addressing.** `--run <ref> --child <segment>[/…][#n]` already reaches any child, file
  children and the children below them included. `history show/steps --child` already read through
  `ChildRunStore`.
- **Refusals lift** with the switch (23d1), because a file child is then a trusted joined child:
  `append --child` (always continues), `continue --child`, `step edit|remove|reorder --child`.
  `rerun --child` stays refused. The docs' "File children, children below a file child, and legacy
  inline children recorded before joined storage remain refused" becomes "Legacy children recorded
  before joined storage remain refused".
- JSON envelopes unchanged (`child` is already there). `history steps`/`show` and `run --json` must
  not serialize `resolvedWorkflow` for a parent's file step; 23d2 adds a test that pins it (and strips
  it at the step formatter if one leaks).

### 7.5 MCP and `CTRLYOKE_WORKING_FILE`

- **`CTRLYOKE_WORKING_FILE` inside any child names its `run.json`.** The phase 4 rule ("inside an
  inline sub-workflow") now covers file children. Docs: `docs/workflows/hooks.md:126`,
  `docs/cli/ctrlyoke-mcp.md:11` and `:35` (which says a file sub-workflow "keeps naming that child's
  `workflow.ctrlyoke.json`").
- **Own execution:** a file child's agent appends, edits, removes and reorders through the
  transaction (§5); its changes land in this run's snapshot.
- **Descendants:** `append_step`, `edit_step`, `remove_step` and `reorder_steps` with `run: {
workflowKey, runRef, child }` now reach file children under the same lane rule. No schema change.
- `workflow_status` and `read_output` of a parent report a file step's path, never its snapshot;
  23d2 pins it with a test.

### 7.6 Bundles, trash, retention, scanners

- **Export:** the root `RUNTIME` entry (raw run file through the bundle transform) carries every
  snapshot, so an imported run keeps them; `sourcePath` is an absolute path and goes through the
  portable path rewriter like `resolvedWorkflowPath` does today. The file itself is not bundled (the
  snapshot is the definition); on another machine its source state is `MISSING`. Every child is
  exported as `CHILD_STATE` + manifest; a legacy child is skipped with a warning (§8).
- **Import:** unchanged for joined children. A bundle from a phase 2–4 development build that holds
  a child `RUNTIME` entry imports without that child, with a warning.
- **Trash, retention, deletion protection** act on the run directory, unchanged.
  `ActiveDescendantScanner` reports only children with a `run.json`: a legacy child can never run
  again, so a stale RUNNING or PAUSED legacy file can never block trashing its parent or deleting an
  attempt (today it could, through `readStatus`'s own-file fallback).
- **`isReferencedAsPriorContext`:** a snapshot's `priorContext: { workflow, run }` sits in the root
  run file, which the scan already reads; its `priorContext` walk must descend into inline bodies and
  snapshots through the walker. The top-level-only walk (`WorkflowLineageRepository.ts:1274`)
  already misses a nested step whose child has not launched yet, inline or file; 24c fixes both.

## 8. Self-contained children on disk (**Decision**)

After 23d1 nothing writes a self-contained child. Children written by phases 2–4 that are
self-contained (file children, anything below one, and the phase 2–3 inline children phase 4 already
calls legacy) are development data.

- **Read: legacy, display only, through the existing branch.** `ChildRunStore.readJoined` returns
  any child with a level lacking `definitionInputs` as `legacy: true` from its own file (today that
  branch returns `selfContained`, and `legacy` only for an inline wrapper via `isInlineWrapperOf`).
  `selfContained` disappears from `JoinedChildRun`. Every reader already treats `legacy` as
  read-only (rows, views, history, MCP reads); continue, mutation, undo and "+N follow-ups" refuse
  it with the phase 4 legacy message; D6 launches a new attempt. `readRunRuntime`, `runExists` and
  `readOwnFileOr` keep their own-file reads for this display.
- **Everything else self-contained is deleted in 24c** (§1.2 P5 rows): the writer and staging, the
  non-joined publish, `isJoinedOrOwnFile` and its writer fallbacks, the own-execution brand,
  `joinsInlineChildren`, the self-contained arms of `RunContinuationService`, token repair, stale
  reclaim, `anchorUnrecordedHistory`, bundles and `isReferencedAsPriorContext`.
- **Phase 6 deletes the display shim** with the inline legacy branch it already planned to delete.
  After that a legacy directory reads as a missing run (`RUN_DELETED`), which every reader handles.

Why not drop them in phase 5: the shim is one branch that exists anyway, and keeping it means the
developer's existing parent runs still display, and that a stale legacy child is handled
deliberately (§7.6) rather than by whatever each reader does with an unreadable child. Why not
migrate: a self-contained copy may differ from its file (its own agent's MCP edits changed only the
copy), and there is no snapshot of what it was read from.

**Invariant.** In 23d1 the `expectNoJoinedChildren(…)` opt-outs that cite a workflow-file child
(about 50 of the 82 in `subWorkflowHost.integration.test.ts`, and those in
`cli-subworkflow.integration.test.ts`) go, so `assertJoinedChildrenHaveNoCopy` checks file children
too; the rest stay only for scenarios that launch no child. In 24c it becomes
`assertNoChildRunCopies`: every child directory in every scenario holds a `run.json` and no
`workflow.ctrlyoke.json`. Production grep invariant: no
`runAddressFilePath` call with a child address outside `ChildRunStore`'s legacy reads and the
anchor-path arithmetic (`childDefinitionAnchorLayout`).

## 9. Persisted-format and protocol impact

| Store / contract                         | Change                                                                                                               | Bump?                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Workflow schema (v1)                     | optional `subWorkflowStep.resolvedWorkflow`, `$defs/resolvedWorkflowDefinition`, both described as run-file only     | no: `npm run schema:update`                             |
| Run file (schema 4)                      | `resolvedWorkflow` on file wrappers at any depth                                                                     | no (additive; no released run file has a workflow step) |
| Definition anchors (1)                   | snapshots are part of the root's anchored definition                                                                 | no (same hash rule)                                     |
| `run.json` (`CHILD_RUN_STATE` 1)         | file children write it; `definitionHash` ignores `resolvedWorkflow` (§4.5)                                           | no (unreleased store)                                   |
| Timeline (3)                             | `definitionInputs.source`/`snapshot`, `inherited` optional; snapshots never carry `resolvedWorkflow`                 | no (optional fields, unreleased)                        |
| Child `workflow.ctrlyoke.json`           | never written; legacy ones read for display until phase 6                                                            | n/a (unreleased)                                        |
| Run bundle (2)                           | no child `RUNTIME` entries written; read ones are skipped                                                            | no (older importers already drop children)              |
| CLI `append`/`continue`/`step … --child` | accepted for file children                                                                                           | additive                                                |
| MCP mutation tools                       | `run` reaches file descendants                                                                                       | additive                                                |
| `CTRLYOKE_WORKING_FILE`                  | names `run.json` in file children too                                                                                | documented meaning change (unreleased feature)          |
| Webview protocol                         | run view `resolvedWorkflowSources`, frame `sourceState`/`sourcePath`, file frames editable, reworded not-run message | n/a                                                     |

**Schema, not a bump.** "Changing the schemas" in `CONTRIBUTING.md` allows "adding an optional
field an older ctrlyoke can safely ignore" without a bump. The latest tag (`v0.10.0`) has no
`subWorkflowStep` in its schema, so no released ctrlyoke can load a run file that contains a
workflow step at all, let alone misread one with a snapshot; and authored files can never carry the
field (the parser refuses it outside run files, §2.6). Nothing an older host might do by ignoring
it is possible. 23a edits `schemas/workflow-schema.json`, runs `npm run schema:update`, and touches
nothing under `schemas/archive/`.

## 10. Decisions

Each is decided here, with Nathan free to overrule; the reasons are in the sections named. They are
numbered `PD<n>` because `D4`–`D13` already name the original sub-workflow decisions (D6 re-entry,
D10 cycles, D11 variables) that this note cites.

- **PD1. The snapshot lives on the wrapper step, as a sibling of `workflow`,** inside its ancestors'
  bodies, so the root run file holds every definition (§2.2).
- **PD2. Stored in the inline-body queue shape plus `trustedExternalRoots`,** converted from the
  parse with the Save allow-lists (§2.3), proved lossless by a shadow test (§4.4).
- **PD3. Stable inline ids inside a snapshot, in its own namespace; group ids `inline-<k>`;** segments
  below a file child are stable ids (§2.4).
- **PD4. One snapshot per wrapper per parent run, shared by attempts and `finalStep` passes,** per
  member by construction; reused by every later launch; dropped only by a change of the wrapper's
  `workflow` value or by seeding (§2.5). Replaces the spec's "per pass".
- **PD5. Run-file only:** declared in the schema, refused in authored input, stripped at every exit,
  never taken from a client (the carry rule) (§2.6).
- **PD6. A separate root-only recorder,** locks root descriptor then root run file (a prefix of the
  transaction's order), first writer wins, `assertOnlySnapshotsAdded`, one record per group (§3.3).
- **PD7. One launch shape** (`definitionSeed` required, `referenceBase` per kind) through
  `loadFromMemoryOrThrow`; every child is joined (§3.4).
- **PD8. File rules in the builder:** no layering, own vars, defaults and trusted roots, host `--var`
  on top, recorded settings defaults overwrite (§3.5, §4.3). Builder version stays 1.
- **PD9. A level whose record names another snapshot, or another kind, is orphaned** (§4.2).
- **PD10. The timeline hash ignores `resolvedWorkflow`** (§4.5).
- **PD11. The transaction's lock order is unchanged; its guards gain a file arm;** a file child's
  root keys, `trustedExternalRoots` included, never change in run mode, and `trustedExternalRoots`
  is read-only in definition mode too (§5).
- **PD12. Source changes are a dashboard notice only;** no re-read within a run; Re-run re-reads
  (§6).
- **PD13. Dry Run unchanged** (§7.3).
- **PD14. Test run of a file child targets the snapshot with file rules and keeps nested
  snapshots;** no snapshot, no Test run (§7.2).
- **PD15. No new CLI or MCP addressing;** refusals for file children lift; `CTRLYOKE_WORKING_FILE`
  names `run.json` in every child (§7.4, §7.5).
- **PD16. Self-contained children become legacy display-only in phase 5; every other
  self-contained path is deleted; the shim goes in phase 6** (§8).
- **PD17. `sourcePath` is the execution-frame path read;** display-time consumers fall back to the
  source checkout (§3.6). The bytes are read once and hashed and parsed together (§3.1).
- **PD18. Group members run their preflight snapshot;** the re-parse of a file changed since group
  preflight is deleted (§3.2).

**Risks**

- **Root run-file size and write amplification.** Each file child adds its definition to the root,
  which every root runtime flush rewrites and hashes. Workflow files are typically a few KB; a group
  of 20 members of a 50 KB file adds 1 MB. Phase 4 already put inline bodies there. 23d2 measures a
  large fixture (flush time before and after) and PQ5 decides no cap; 23d2 warns above 256 KB per snapshot.
- **Root revision churn.** Each record bumps the root revision, so a root definition edit in flight
  is refused and resynced, as for an MCP append, and the root timeline commits one more (unchanged)
  snapshot per file launch. Batching per group bounds it.
- **Lossy conversion.** A field missing from `buildAuthoredWorkflow`'s allow-lists would silently
  change what a file child runs. The shadow test (§4.4) covers the fixture corpus; a field added to
  the schema later must be added to the allow-lists anyway (Save loses it otherwise).
- **Future format migrations** (`FormatMigrations`, a `schema:bump`) must migrate snapshots inside
  run files, at any depth, as they must inline bodies. Recorded for `CONTRIBUTING.md`'s schema
  section in 24d.
- **Users expect file follow-ups to persist.** They do not survive Re-run (PD4, spec). The copy
  notice (§7.1) and the docs say so plainly.
- **A rewind no longer re-reads the file** (§2.5). The notice says so; PQ1 defers reload to Sync with file.
- **Cousins** share nested bodies, now nested snapshots too (round 20 gap), unchanged.
- **Webview payload.** The parent's run view carries every snapshot. Inline bodies are already sent;
  if it matters, the run view publisher can replace `resolvedWorkflow.definition` with a summary for
  the parent (the frame session is built host-side anyway).
- **The fallback.** If the shadow test cannot pass without per-field exceptions, stop before 23d1 and
  keep `loadPromptFile` for file children with the snapshot recorded beside it; only follow-ups would
  then need the self-contained arm. Not expected: the conversion is the Save path users rely on.

## 11. Phase 5 questions, decided

The spec's round 21 review decided these; Nathan may overrule. `PQ` distinguishes them from
phase 4's Q-numbers.

- **PQ1. Reload:** no reload within a run in phase 5. Add file children to `SYNC_WITH_FILE_PLAN.md`;
  the source-changed notice points to Re-run meanwhile.
- **PQ2. Follow-ups:** file follow-ups are run-local; Re-run reads the file again. No **Save as
  workflow file…** in phase 5.
- **PQ3. Legacy:** retain phase 2–4 self-contained children as read-only display until phase 6.
- **PQ4. Edit in a new run:** retain phase 3's selected step and **Open file**, without pre-reading.
- **PQ5. Size:** no cap; 23d2 measures flush cost and logs a warning above 256 KB per snapshot.

## 12. Step breakdown

Each step is one session and leaves `npm test` green; docs land with the step that changes what
users see. Round 22 applies the review and starts 23a; rounds 23–25 follow the spec forecast. Each step relies on the preceding steps unless stated otherwise. **Fit** names
the harness that suits the step (round 5 and 8 lessons: broad and cross-module work to claude-cli,
narrow and file-bounded work to codex).

### Round 22: snapshot shape

1. **23a. Snapshot shape, schema, validation, strip and carry** (behaviour-neutral: nothing records
   a snapshot yet). Fit: claude-cli.
   - `ResolvedWorkflowSnapshot`, `ResolvedWorkflowDefinition`, `SubWorkflowStep.resolvedWorkflow`
     (`src/types/CtrlYokeTypes.ts`); `RESOLVED_WORKFLOW_SOURCE_STATES` (`DashboardConstants.ts`).
   - Relies on 22-fix1 for later recorder safety; no snapshot is recorded in this step.
   - Schema (§2.6) and `npm run schema:update`.
   - Walker opt-in `SNAPSHOT` boundary and per-caller choices (§2.6; `InlineWorkflowDefinitionWalker.ts`, `WorkflowStepPathRebaser.ts`, `WorkflowBundleAnalyzer.ts`, parser and sanitizer); `withInlineIdentities` fills
     inside snapshots (`InlineIdentity.ts`).
   - `PromptFileParser.inlineForbiddenKeyIssues`/`inlineWorkflowIssues`: authored refusal,
     run-file acceptance with file-root rules, snapshot validation.
   - `stripRunOnlyStepContent` behind `stripStepRuntime`, `withoutInlineRuntime`,
     `stripInlineDefinitionRuntime` (`WorkflowStepSanitizer.ts`, the walker).
   - `src/core/ResolvedWorkflowSnapshot.ts`: `snapshotDefinitionOf`, `carryResolvedWorkflow(s)`;
     the carry wired into `PromptQueue` step replacement, RCS `transformEdit`/`transformUndoRedo`
     and `commitInlineWrapper` (which now keeps ids).
   - Tests: each exit in §2.6 strips (Save, Save As, `seedNewRun`, Extract with a nested snapshot,
     timeline snapshot, clipboard, bundle `DEFINITION`); a top-level file step in an authored file and MCP `append_step`, MCP `edit_step` and a
     queued workflow carrying `resolvedWorkflow` are refused; a run file with a snapshot validates,
     one with a snapshot on an inline wrapper or with a forbidden root key does not; an outside edit
     of a nested snapshot is `CHANGED_OUTSIDE`; the carry keeps a snapshot across a rename and an
     `onFail` edit, drops it on a path change, and ignores a client-supplied one; the writer fills
     ids inside a snapshot; `snapshotDefinitionOf` for a `.prompt.md`, a YAML file with groups and a
     single-step file.
   - Docs: none (generated reference pages follow from `schema:update`).
   - Must not touch: the launch path, `ChildRunStore`, the transaction, the dashboard.

### Round 23: snapshot plumbing

2. **23b1. Body accessor and file builder** (behaviour-neutral). Fit: claude-cli. Relies on 23a.
   - `wrapperBodyOf`/`withWrapperBody` (`InlineProjection.ts`) and their use in
     `resolveInlineWrapper`, `resolveInlinePath`, `replaceInlineWrapper`.
   - `ChildDefinitionInputs.source`/`snapshot`, optional `inherited`; `ChildDefinitionSeed.source`
     (`SubWorkflowTypes.ts`); `buildChildDefinition`'s file branch, `buildChildLaunch` for a file
     seed (`ChildDefinitionBuilder.ts`, `ChildRunStore.ts`).
   - Carry `resolvedWorkflow` through `buildSubWorkflowStepFromSource` (§4.2–§4.3).
   - Tests: the §4.4 shadow suite and file builder unit cases, including depth-2 inline → file
     normalization retaining the nested snapshot.
   - Docs: none (behaviour-neutral).
   - Must not touch: launch, chain rebuild, transaction, dashboard.
3. **23b2. Chain rebuild and transaction file arm** (synthetic trees). Fit: claude-cli. Relies on 23a and 23b1.
   - `rebuildChildChain` file levels and the orphan rule (§4.2); `replaceWrapperChain`,
     `assertOnlyAddressedBodyChanged`, `joinedViewOf` through the accessor; step 6 validation
     (`ChildDefinitionTransaction.ts`).
   - `timelineDefinitionHashOf` in `childRunStateOf` (`ChildRunStateFile.ts`) (§4.5).
   - `childRunTree.ts` (test helper) writes a root whose wrapper holds a snapshot and a joined file
     child with a file launch record.
   - Tests: a follow-up, edit, reorder and undo through a
     synthetic joined file child (root idle and running) land in the snapshot and refuse an
     executed-step change, a `sourcePath` change and a `trustedExternalRoots` change; depth 3
     alternating file/inline/file; an attempt whose snapshot was replaced reads orphaned; a
     grandchild snapshot record leaves the child's `timelineRevision` alone while an inline
     grandchild follow-up moves it.
   - Docs: none (behaviour-neutral).
   - Must not touch: `SubWorkflowStepRunner`, `SubWorkflowLauncher`, `WorkflowInstance`, the
     dashboard host and webview.
4. **23c. The recorder** (no production caller yet). Fit: codex (a new module with a bounded API). Relies on 22-fix1, 23a, 23b1 and 23b2.
   - `src/core/orchestration/ChildSnapshotRecorder.ts` (§3.3): locks, verified read, chain rebuild
     for a child parent, `assertOnlySnapshotsAdded`, anchored write, commit listeners; widen the commit event address to `RunAddress` (§3.3).
   - Tests: root idle; root running in a live `PromptQueue` (record, then a token-totals `skipMerge` flush keeps the snapshot, a root
     edit at the old revision is refused and resynced, as the phase 4 probe); a joined parent child
     running (its live queue adopts it; its `run.json` `timelineRevision` does not move); two
     records racing (first writer wins); a batch of three members in one write; a changed
     `workflowRef` refused; an untrusted root refused; lock order under contention with a
     concurrent `ChildDefinitionTransaction.mutate`.
   - Docs: none (no production caller).
   - Must not touch: anything that launches.

### Round 24: the switch

5. **23d1. One launch path and integration flips.** Fit: claude-cli. Relies on 23a, 23b1, 23b2 and 23c; the switch and flips land together.
   - `SubWorkflowStepRunner`: §3.1 for sequential file steps, §3.2 for group preflight (one batched
     record), deletion of `parseSubWorkflowChild`'s re-read, `hasSubWorkflowChildChanged` and
     `ParsedSubWorkflowFile`; the parser's content entry point if missing (`PromptFileParser.ts`).
   - `SubWorkflowLaunchRequest.source` one shape (§3.4); `SubWorkflowLauncher.startChild` one load
     call; `WorkflowInstance.loadJoinedChildLaunch` file seeds (own source and trust identity);
     `promoteChildRun` refuses a file launch without a snapshot. A file child now records
     `definitionInputs`, so `joinsInlineChildren` is true for it and the inline children below it
     launch joined with no further change (the flag itself goes in 24c).
   - The integration suites' file-child scenarios now run joined: their
     `expectNoJoinedChildren("its child is a workflow file")` opt-outs are removed, and every test
     that asserted a refusal for a file child (CLI `--child`, MCP own-execution edits of a copy)
     flips to the joined behaviour.
   - Docs: none yet; 23d2 follows with the user-facing documentation.
   - Must not touch: the dashboard host and webview, the legacy branch and dead self-contained code.
6. **23d2. Behaviour tests, measurement and docs.** Fit: codex. Relies on 23d1.
   - Add the per-snapshot size warning to the recorder (`ChildSnapshotRecorder.ts`).
   - New tests: `--var` reaches a file child; a file child's relative script, `@` reference and
     nested `workflow:` path resolve against `sourcePath`'s directory; its own `trustedExternalRoots`
     apply; a cycle through a reused snapshot is refused; a group member admitted after its file
     changed runs the preflight copy; a rewind relaunches from the snapshot (follow-up included); a
     `finalStep` file child's pass 2 runs pass 1's appended step (phase 4 Q5); Re-run reads the edited file;
     `history steps --json`, `workflow_status` and `read_output` carry no `resolvedWorkflow`; a large
     snapshot's flush cost is measured and logged in the commit message; log a warning above 256 KB per snapshot (no cap, PQ5).
   - Docs: `docs/cli/ctrlyoke.md` and `docs/workflows/sub-workflow-steps.md` "Continuing a child run
     directly" (file children no longer refused), `docs/workflows/hooks.md:126`,
     `docs/cli/ctrlyoke-mcp.md:11`, `:35` (`CTRLYOKE_WORKING_FILE`), `SYNC_WITH_FILE_PLAN.md` (include file children, PQ1), `docs/reference/mcp-tools.md` if
     it names the refusal.
   - Must not touch: the dashboard host and webview (file frames stay read-only until 24a), the
     legacy branch and the dead self-contained code (24c).

### Round 25: dashboard, cleanup, docs

7. **24a. Dashboard host.** Fit: claude-cli. Relies on 23d1 and 23d2.
   - `materializeInlineChain` file levels with their reference base (`InlineChainMaterializer.ts`); update `InlineProjectionResolution.stepKindToken`.
   - `InlineProjectionService`: `loadSession` through the accessor (definition mode on a snapshot),
     joined sessions for file levels in `open`, `frameReadOnlyState` and the definition-mode commit
     for file bodies (with the `trustedExternalRoots` refusal), `fileChild` meaning, reworded
     `INLINE_FILE_CHILD_NOT_RUN_MESSAGE`.
   - `ResolvedWorkflowSourceCheck` (§6) and the run view / frame fields; `RunViewPublisher` fills
     `resolvedWorkflowSources`.
   - `InlineTestRunLauncher` and `planTestRunPlacement` on file levels (§7.2).
   - Router: file run-mode frames pass the `joinedChild` gate like inline ones (no new message types).
   - Tests (Mocha): open a file frame in definition mode after a rewind and commit an edit; a
     run-mode file frame's follow-up, undo, Continue and Stop; the `trustedExternalRoots` refusal;
     source states `UNCHANGED`/`CHANGED`/`MISSING` and the cache; Test run of a file frame (file
     rules, reference base, nested snapshot kept) and its placement; a file wrapper without a
     snapshot still refuses to open.
   - Docs: none (webview documentation lands in 24b).
   - Must not touch: the webview, the legacy branch.
8. **24b. Webview.** Relies on 24a. Fit: codex or claude-cli (bounded to `src/ui/webview-react/`).
   - Copy notice and source-changed banner on file frames (`InlineProjectionBanners`), the file
     variant of `PARENT_CONTINUED_NOTE`, step count and marker on the wrapper row and summary card
     (`useSubWorkflowStepCard`, `subWorkflowDisplay.ts`, `InlineWorkflowSummaryCard`), Test run
     enabled on file frames, `trustedExternalRoots` read-only in a file definition frame's properties.
   - Tests: Vitest for each.
   - Docs: `docs/workflows/sub-workflow-steps.md` (following up a file child, its copy, the notice,
     Test run of a file child, "Editing after a run"), `docs/guide/dashboard.md`.
   - Must not touch: host code.
9. **24c. Legacy and deletions.** Relies on 23d1, 23d2 and 24a. Fit: claude-cli (broad deletions).
   - §8: `readJoined` legacy for every self-contained child, `selfContained` removed; every P5 row
     of §1.2 marked 24c; `ActiveDescendantScanner` ignores children without `run.json`;
     `isReferencedAsPriorContext` walks nested bodies and snapshots; bundle export and import of
     legacy children.
   - `assertNoChildRunCopies` replaces `assertJoinedChildrenHaveNoCopy` (`src/test/helpers/
childRunTree.ts`); the §8 grep invariant.
   - Tests: a legacy file child (fixture written the phase 2 way) displays, refuses continue and
     edits, relaunches through D6, never blocks trashing its parent, is skipped by export with a
     warning; a phase 2–4 bundle with a child `RUNTIME` entry imports without it.
   - Docs: none (legacy is development data).
   - Must not touch: user-visible behaviour of joined children.
10. **24d. Docs, changelog, dead code.** Relies on 24a–24c. Fit: codex.

- `CHANGELOG.md` **Added** entries rewritten (unreleased): file children are stored with their
  parent run, can be followed up, test-run and viewed before they run again; a file child's
  changes stay in that run.
- `docs/workflows/sub-workflow-steps.md` sweep for every "file child … read-only/refused" line
  (`:852`, `:912`, `:919`, `:972`); `docs/guide/dry-run.md` unchanged (§7.3);
  `CONTRIBUTING.md` "Changing the schemas" notes that a migration must reach snapshots and inline
  bodies inside run files.
- `scripts/find-dead-methods.mjs` over phase 5 files; `npm run check:docs`.
- Must not touch: production behaviour.

## 13. Spec amendments still pending

The round 21 review already applied the File children, The model item 1, and Phases 5
amendments to the spec. The remaining proposals below should be checked against the spec as
implementation lands:

- **Status / Layout and addressing:** replace the phase 5 transitional self-contained layout with
  all children joined; legacy development children remain read-only until phase 6.
- **Execution, Loading a child:** distinguish inline inheritance from file rules; record the
  snapshot identity and orphan attempts whose wrapper no longer matches.
- **Execution, Phase 4 scope:** move the file-child refusal to history when phase 5 lifts it.
- **Test runs:** include file paths once a snapshot exists.
- **Bundles, trash, retention:** legacy children are never active and bundles skip them.
- **Phases, 6:** delete the legacy self-contained display branch.
